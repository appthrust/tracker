package sandboxdispatch

import (
	"bytes"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"io"
	"regexp"
	"time"

	"github.com/appthrust/tracker/cmd/server/internal/store"
)

const (
	claimPath    = "/v1/dispatch/claim"
	completePath = "/v1/dispatch/complete"
	pollPath     = "/v1/dispatch/poll"
	replyPath    = "/v1/dispatch/reply"
	pollWait     = 10 * time.Second
	LiveTimeout  = 5 * time.Second
	messageLimit = 4096
)

// Both sides select their own destination and independently check the
// approval tuple. No URL, command, template, credential or issue is sent.
type pins struct {
	Project, Source, Installation, Approval                   string
	ProjectUID, SourceUID, MemberUID, BindingUID, TemplateUID string
}

type lease struct {
	Pins pins
	Job  store.SandboxJob
}

type completion struct {
	Lease    lease
	Instance store.SandboxInstance
	Result   string
}

type challenge struct {
	Pins   pins
	Nonce  string
	Target store.SandboxInstance
	Caller store.SandboxCaller
	Until  time.Time
}

type proof struct {
	Challenge challenge
	Live      bool
}

var (
	pinID     = regexp.MustCompile(`^[a-z0-9][-a-z0-9]{0,62}$`)
	projectID = regexp.MustCompile(`^pj-[a-z0-9]([-a-z0-9]{0,48}[a-z0-9])?$`)
	leaseID   = regexp.MustCompile(`^[0-7][0-9A-HJKMNP-TV-Z]{25}$`)
)

func (p pins) valid() bool {
	return p.Project != p.Source && projectID.MatchString(p.Project) && projectID.MatchString(p.Source) &&
		pinID.MatchString(p.Installation) && pinID.MatchString(p.Approval) &&
		p.ProjectUID != p.SourceUID && pinID.MatchString(p.ProjectUID) && pinID.MatchString(p.SourceUID) &&
		pinID.MatchString(p.MemberUID) && pinID.MatchString(p.BindingUID) && pinID.MatchString(p.TemplateUID)
}

func validInstance(v store.SandboxInstance) bool {
	return validID(v.ID) && assignment.MatchString(v.AssignmentID) && !v.ExpiresAt.IsZero()
}

func (l lease) valid(p pins, now time.Time) bool {
	j := l.Job
	if l.Pins != p || !leaseID.MatchString(j.RunID) || !leaseID.MatchString(j.Claim) || !now.Before(j.ClaimUntil) {
		return false
	}
	switch j.Action {
	case store.SandboxCreate:
		return j.Sandbox == (store.SandboxInstance{})
	case store.SandboxDelete, store.SandboxExec:
		return !j.RecoverOnly && validInstance(j.Sandbox)
	default:
		return false
	}
}

func (c completion) valid(p pins) bool {
	if !c.Lease.valid(p, time.Now()) {
		return false
	}
	j := c.Lease.Job
	if j.Action != store.SandboxCreate {
		return c.Instance == j.Sandbox
	}
	if c.Result == success {
		return validInstance(c.Instance)
	}
	return c.Instance == (store.SandboxInstance{})
}

// Only these two ends of the same binary speak this protocol. Require the
// exact encoding we emit so missing, duplicate, aliased and unknown members
// (including in nested objects) cannot change a lease or an observation.
func readMessage(body io.Reader, dst any) bool {
	data, err := io.ReadAll(io.LimitReader(body, messageLimit+1))
	if err != nil || len(data) > messageLimit || json.Unmarshal(data, dst) != nil {
		return false
	}
	encoded, err := json.Marshal(dst)
	return err == nil && bytes.Equal(data, encoded)
}

func ServerName(project string) string { return "tracker-private.trackergw-" + project + ".svc" }

func SingleDNS(leaf *x509.Certificate) string {
	if leaf == nil || len(leaf.DNSNames) != 1 || len(leaf.IPAddresses)+len(leaf.URIs)+len(leaf.EmailAddresses) != 0 {
		return ""
	}
	return leaf.DNSNames[0]
}

func VerifiedDNS(state *tls.ConnectionState) string {
	if state == nil || len(state.VerifiedChains) == 0 || len(state.PeerCertificates) == 0 {
		return ""
	}
	return SingleDNS(state.PeerCertificates[0])
}
