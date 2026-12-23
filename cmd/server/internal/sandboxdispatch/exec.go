package sandboxdispatch

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/appthrust/tracker/cmd/server/internal/store"
)

func (c *Client) exec(ctx context.Context, instance store.SandboxInstance) string {
	if result := c.readiness(ctx, instance); result != success {
		return result
	}
	// Leave time for the relay to send its terminal event and for Tracker to
	// complete the claim, but never run beyond this Sandbox's lifetime.
	deadline := time.Now().Add(255 * time.Second)
	if instance.ExpiresAt.Before(deadline) {
		deadline = instance.ExpiresAt
	}
	ctx, cancel := context.WithDeadline(ctx, deadline)
	defer cancel()
	const command = `{"command":["/tracker-agent"],"timeoutSeconds":240}`
	req := c.request(ctx, http.MethodPost, "/"+instance.ID+"/console/exec/stream", strings.NewReader(command))
	if req == nil {
		return retry
	}
	req.Header.Set("Accept", "text/event-stream")
	req.Header.Set("X-Sandbox-Assignment", instance.AssignmentID)
	// No idempotency key or replayable body: even a lost response may mean
	// /tracker-agent already started. Only pre-submit failures may retry.
	req.GetBody = nil
	resp, err := c.http.Do(req)
	if err != nil {
		return failed
	}
	defer resp.Body.Close()
	media, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if resp.StatusCode != http.StatusOK || err != nil || media != "text/event-stream" || !exited(resp.Body) {
		return failed
	}
	return success
}

// Platform sends comment keepalives and single-line JSON events. Output comes
// from the Sandbox: discard it without decoding, logging or treating it as an exit.
func exited(body io.Reader) bool {
	// A 32 KiB output frame fits the scanner's 64 KiB line limit after base64.
	stream := &io.LimitedReader{R: body, N: 2 << 20}
	s := bufio.NewScanner(stream)
	for s.Scan() {
		line := s.Bytes()
		if len(line) == 0 || line[0] == ':' {
			continue
		}
		exit := bytes.Equal(line, []byte("event: exit"))
		if !exit && !bytes.Equal(line, []byte("event: output")) {
			return false
		}
		if !s.Scan() {
			return false
		}
		data, ok := bytes.CutPrefix(s.Bytes(), []byte("data: "))
		if !ok {
			return false
		}
		if exit {
			var result struct {
				ExitCode *int `json:"exitCode"`
			}
			if json.Unmarshal(data, &result) != nil || result.ExitCode == nil || *result.ExitCode != 0 {
				return false
			}
		}
		if !s.Scan() || len(s.Bytes()) != 0 {
			return false
		}
		if exit {
			return !s.Scan() && s.Err() == nil && stream.N > 0
		}
	}
	return false
}
