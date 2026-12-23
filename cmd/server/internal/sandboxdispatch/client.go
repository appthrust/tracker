// Package sandboxdispatch runs Tracker's leased jobs through the Project's
// Platform API. It never contacts a Sandbox endpoint or receives its credentials.
package sandboxdispatch

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/appthrust/appserver-go/appserver/platformenv"
	"github.com/appthrust/tracker/cmd/server/internal/store"
)

var (
	sandboxName = regexp.MustCompile(`^[a-z]([a-z0-9-]*[a-z0-9])?$`)
	assignment  = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

type Client struct {
	base, project, template, tokenFile string
	createBody                         []byte
	http                               http.Client
}

func New(origin, project, template, tokenFile string) (*Client, error) {
	if _, err := platformenv.Validate(origin, project); err != nil || !strings.HasPrefix(origin, "https://") || strings.ContainsAny(origin, "?#") {
		return nil, errors.New("sandbox dispatch requires an HTTPS Platform origin and a valid Project ID")
	}
	if len(template) > 40 || !sandboxName.MatchString(template) || strings.TrimSpace(tokenFile) == "" {
		return nil, errors.New("sandbox dispatch requires a valid template and a token file")
	}
	body, err := json.Marshal(struct {
		Template string `json:"template"`
	}{template})
	if err != nil {
		return nil, err
	}
	return &Client{
		base:       strings.TrimSuffix(origin, "/") + "/api/v1/projects/" + project + "/sandboxes",
		project:    project,
		template:   template,
		tokenFile:  tokenFile,
		createBody: body,
		http: http.Client{
			Transport:     &http.Transport{MaxResponseHeaderBytes: 32 << 10, IdleConnTimeout: time.Minute},
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}, nil
}

// Reopen the machine token for each call, including the readback after DELETE.
// Keep both transport errors and response bodies out of job results and logs.
func (c *Client) request(ctx context.Context, method, suffix string, body io.Reader) *http.Request {
	if ctx.Err() != nil {
		return nil
	}
	f, err := os.Open(c.tokenFile)
	if err != nil {
		return nil
	}
	defer f.Close()
	const maxToken = 16 << 10
	token, err := io.ReadAll(io.LimitReader(f, maxToken+1))
	if err != nil || len(token) > maxToken {
		return nil
	}
	token = bytes.TrimSpace(token)
	if len(token) == 0 || bytes.ContainsAny(token, " \t\r\n") {
		return nil
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+suffix, body)
	if err != nil {
		return nil
	}
	req.Header.Set("Authorization", "Bearer "+string(token))
	req.Header.Set("Cache-Control", "no-cache")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return req
}

// metadata returns zero when the effect is unknown. Only create and delete are
// safe to replay; console execution has a separate, single-attempt path.
func (c *Client) metadata(req *http.Request, into any) int {
	ctx, cancel := context.WithTimeout(req.Context(), 10*time.Second)
	defer cancel()
	resp, err := c.http.Do(req.WithContext(ctx))
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if into != nil && (resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusAccepted) {
		const maxResponse = 64 << 10
		data, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
		if err != nil || len(data) > maxResponse || json.Unmarshal(data, into) != nil {
			return 0
		}
	}
	return resp.StatusCode
}

type resource struct {
	ID           string    `json:"id"`
	ProjectID    string    `json:"projectId"`
	Template     string    `json:"template"`
	Mine         bool      `json:"mine"`
	AssignmentID string    `json:"assignmentId"`
	ExpiresAt    time.Time `json:"expiresAt"`
	Phase        string    `json:"phase"`
	Runtime      struct {
		Ready bool `json:"ready"`
	} `json:"runtime"`
}

func (c *Client) owns(r resource) bool {
	return r.Mine && r.ProjectID == c.project && r.Template == c.template && assignment.MatchString(r.AssignmentID)
}

func validID(id string) bool { return len(id) <= 63 && sandboxName.MatchString(id) }

func metadataFailure(status int) string {
	if status == 0 || status == http.StatusRequestTimeout || status == http.StatusConflict || status == http.StatusTooManyRequests || status >= 500 {
		return retry
	}
	return failed
}

func (c *Client) create(ctx context.Context, job store.SandboxJob) (store.SandboxInstance, string) {
	var instance store.SandboxInstance
	req := c.request(ctx, http.MethodPost, "", bytes.NewReader(c.createBody))
	if req == nil {
		return instance, deferred
	}
	req.Header.Set("Idempotency-Key", "tracker-create-"+job.RunID)
	if job.RecoverOnly {
		req.Header.Set("X-Sandbox-Replay-Only", "true")
	}
	var response struct {
		Resource resource `json:"resource"`
	}
	if status := c.metadata(req, &response); status != http.StatusAccepted {
		switch status {
		case http.StatusTooManyRequests, http.StatusConflict:
			return instance, deferred
		case http.StatusPreconditionFailed:
			if job.RecoverOnly {
				return instance, missing
			}
		}
		return instance, metadataFailure(status)
	}
	r := response.Resource
	if !validID(r.ID) || !c.owns(r) || r.ExpiresAt.IsZero() {
		return instance, failed
	}
	return store.SandboxInstance{ID: r.ID, AssignmentID: r.AssignmentID, ExpiresAt: r.ExpiresAt}, success
}

func (c *Client) observe(ctx context.Context, instance store.SandboxInstance) (resource, string) {
	var r resource
	if !validID(instance.ID) || !assignment.MatchString(instance.AssignmentID) {
		return r, failed
	}
	req := c.request(ctx, http.MethodGet, "/"+instance.ID, nil)
	if req == nil {
		return r, retry
	}
	switch status := c.metadata(req, &r); status {
	case http.StatusNotFound:
		return r, missing
	case http.StatusOK:
		if r.ID != instance.ID || r.ProjectID != c.project {
			return r, failed
		}
		if r.AssignmentID != instance.AssignmentID && assignment.MatchString(r.AssignmentID) {
			// The recorded incarnation is gone. Never touch its successor.
			return r, missing
		}
		if !c.owns(r) {
			return r, failed
		}
		return r, success
	default:
		return r, metadataFailure(status)
	}
}

func (c *Client) readiness(ctx context.Context, instance store.SandboxInstance) string {
	if !time.Now().Before(instance.ExpiresAt) {
		return failed
	}
	r, result := c.observe(ctx, instance)
	if result != success {
		return result
	}
	if !r.ExpiresAt.Equal(instance.ExpiresAt) || !time.Now().Before(r.ExpiresAt) {
		return failed
	}
	switch r.Phase {
	case "Running":
		if r.Runtime.Ready {
			return success
		}
		return retry
	case "Pending", "Starting":
		return retry
	default:
		return failed
	}
}

// Live requires a fresh owner-scoped read of the exact recorded incarnation.
func (c *Client) Live(ctx context.Context, instance store.SandboxInstance) bool {
	return c.readiness(ctx, instance) == success
}

func (c *Client) remove(ctx context.Context, job store.SandboxJob) string {
	instance := job.Sandbox
	r, result := c.observe(ctx, instance)
	if result != success {
		return result
	}
	if r.Phase == "Terminating" {
		return retry
	}
	req := c.request(ctx, http.MethodDelete, "/"+instance.ID, nil)
	if req == nil {
		return retry
	}
	// Platform also checks the assignment at mutation time. A new claim may
	// retry a cached conflict only after another successful identity check.
	req.Header.Set("X-Sandbox-Assignment", instance.AssignmentID)
	req.Header.Set("Idempotency-Key", "tracker-delete-"+job.Claim)
	if status := c.metadata(req, nil); status != http.StatusAccepted {
		return metadataFailure(status)
	}
	_, result = c.observe(ctx, instance)
	switch result {
	case missing:
		return success
	case success:
		return retry // Still present, possibly held by a finalizer.
	default:
		return result
	}
}
