package store

import (
	"database/sql"
	"errors"
	"time"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/oklog/ulid/v2"
)

func (t *Tx) startSandbox(issue *domain.Issue, actor domain.Actor, digest *string) error {
	if !t.workspaceLocked || (t.Ergo != nil) != (digest != nil) {
		return httpx.Forbidden()
	}
	if t.Ergo == nil {
		// An in-flight same-Project revision must not create a job after
		// another revision has installed a cross-Project approval.
		var strict bool
		if err := t.SQL.QueryRowContext(t.Context, `SELECT EXISTS(SELECT 1 FROM tracker_sandbox_approval WHERE workspace_id=$1 AND revoked_at IS NULL)`, t.WorkspaceID).Scan(&strict); err != nil {
			return err
		}
		if strict {
			return httpx.Forbidden()
		}
	}
	run, err := t.startRun(issue.ID, RunStart{Session: "Sandbox"}, actor)
	if err != nil {
		return err
	}
	if t.Ergo == nil {
		return t.Exec(`INSERT INTO tracker_sandbox_run(run_id) VALUES($1)`, run.ID)
	}
	return t.Exec(`INSERT INTO tracker_sandbox_run(run_id,approval_id,issue_version,input_sha256,input_bytes,title_bytes)
 VALUES($1,$2,$3,$4,$5,$6)`, run.ID, t.Ergo.ApprovalID, issue.UpdatedAt, *digest, len(ergorun.Prompt(issue.Title, issue.Description)), len(issue.Title))
}

// An ordinary key cannot end the managed workflow indirectly by canceling
// the issue or reassigning it before marking it complete.
func (t *Tx) guardManagedIssue(issue domain.Issue, reassigned bool, status Field[string], who domain.Actor) error {
	// People may withdraw work. Completing a strict assignment, however,
	// requires AnswerRequest to have recorded the delegator's review first.
	if !reassigned || (who.Kind != "agent" && !who.Key) {
		if status.Value == nil || *status.Value == issue.StatusID {
			return nil
		}
		after, err := t.Status(*status.Value)
		if err != nil {
			return invalid("Status must belong to this workspace")
		}
		if !closed(after.Category) || (after.Category == "canceled" && who.Kind != "agent" && !who.Key) {
			return nil
		}
	}
	return t.guardManagedRun(issue.ID, who.Kind != "agent")
}

func (t *Tx) guardManagedRun(issueID string, strictOnly bool) error {
	var protected bool
	err := t.SQL.QueryRowContext(t.Context, `SELECT EXISTS(
 SELECT 1 FROM tracker_run r JOIN tracker_sandbox_run m ON m.run_id=r.id
 WHERE r.issue_id=$1 AND (NOT $2 OR m.approval_id IS NOT NULL) AND (r.state IN ('running','waiting') OR EXISTS (
 SELECT 1 FROM tracker_request q WHERE q.run_id=r.id AND q.kind='review' AND q.state='open')))`, issueID, strictOnly).Scan(&protected)
	if err != nil {
		return err
	}
	if protected {
		return httpx.Forbidden()
	}
	return nil
}

func (t *Tx) managedRun(id string) (bool, error) {
	var managed bool
	err := t.SQL.QueryRowContext(t.Context, `SELECT EXISTS(SELECT 1 FROM tracker_sandbox_run WHERE run_id=$1)`, id).Scan(&managed)
	return managed, err
}

// An ordinary key for the same handle is not the authority of a managed Run.
// Only SandboxOperation supplies the verified Run, on a request-local Tx copy.
func (t *Tx) authorizeRunWriter(id string) error {
	if t.sandboxRun == id {
		return nil
	}
	managed, err := t.managedRun(id)
	if err != nil {
		return err
	}
	if managed {
		return httpx.Forbidden()
	}
	return nil
}

// Both the dispatcher and the presenter resolve the *current* Run from the
// same facts. Keep deleted issues in this join so revocation cannot hide work
// from cleanup. Only the Run lease is inclusive (see domain.RunState).
const sandboxRuns = `WITH jobs AS (
 SELECT m.*,r.issue_id,r.agent_id,r.started_at,r.lease_expires_at,a.name AS agent_name,a.handle,a.owner_sub,a.owner_name,
 CASE WHEN m.approval_id IS NOT NULL THEN i.title ELSE '' END AS title,
 CASE WHEN m.approval_id IS NOT NULL THEN i.description ELSE '' END AS description,
 CASE WHEN r.state NOT IN ('running','waiting') THEN 'terminal'
      WHEN r.lease_expires_at < $3 THEN 'lease_expired'
      WHEN m.expires_at <= $3 THEN 'sandbox_expired'
      WHEN m.approval_id IS NOT NULL AND (NOT $6 OR p.revoked_at IS NOT NULL OR p.policy_sha256<>$5
        OR p.agent_id<>a.id OR p.owner_sub<>a.owner_sub OR i.delegator_sub IS DISTINCT FROM p.delegator_sub) THEN 'sandbox_revoked'
      WHEN a.handle <> $2 OR a.disabled OR i.deleted_at IS NOT NULL
        OR i.assignee_sub IS DISTINCT FROM 'agent:'||a.id OR i.delegator_sub IS NULL
        OR s.category NOT IN ('backlog','unstarted','started') THEN 'sandbox_revoked'
      ELSE '' END AS stopped,
 r.state='succeeded' AND m.expires_at > $3
 AND (m.approval_id IS NULL OR ($6 AND p.revoked_at IS NULL AND p.policy_sha256=$5)) AND EXISTS (
   SELECT 1 FROM tracker_request q WHERE q.run_id=r.id AND q.kind='review' AND q.state='open'
 ) AS reviewing
 FROM tracker_sandbox_run m JOIN tracker_run r ON r.id=m.run_id
 JOIN tracker_issue i ON i.id=r.issue_id JOIN tracker_status s ON s.id=i.status_id
 JOIN tracker_agent a ON a.id=r.agent_id AND a.workspace_id=i.workspace_id
 LEFT JOIN tracker_sandbox_approval p ON p.id=m.approval_id AND p.workspace_id=i.workspace_id
 WHERE i.workspace_id=$1 AND m.action <> 'done'
 AND ((m.approval_id IS NULL AND $4='') OR p.route_sha256=$4)
) `

const sandboxColumns = `run_id,action,coalesce(claim,''),create_uncertain,
 coalesce(sandbox_id,''),coalesce(assignment_id,''),expires_at,coalesce(pod_uid,''),
 issue_id,agent_id,agent_name,handle,owner_sub,owner_name,started_at,stopped,reviewing,lease_expires_at,
 title,description,coalesce(input_sha256,''),coalesce(input_bytes,0),coalesce(title_bytes,0),
 inference_request_id IS NOT NULL,coalesce(output_comment_id,''),claim_until`

type sandboxState struct {
	SandboxJob
	uncertain                  bool
	podUID                     string
	issueID                    string
	agent                      domain.Agent
	startedAt                  time.Time
	stopped                    string
	reviewing                  bool
	leaseUntil                 time.Time
	title, description, digest string
	inputBytes, titleBytes     int
	admitted                   bool
	commentID                  string
}

func (t *Tx) sandboxState(now time.Time, predicate string, args ...any) (sandboxState, error) {
	auth, err := t.ergoAuthority(now)
	if err != nil {
		return sandboxState{}, err
	}
	params := append([]any{t.WorkspaceID, t.sandboxAgent, now, auth.route, auth.policy, auth.live}, args...)
	row := t.SQL.QueryRowContext(t.Context, sandboxRuns+`SELECT `+sandboxColumns+` FROM jobs WHERE `+predicate, params...)
	var s sandboxState
	var expires, claimUntil sql.NullTime
	err = row.Scan(&s.RunID, &s.Action, &s.Claim, &s.uncertain,
		&s.Sandbox.ID, &s.Sandbox.AssignmentID, &expires, &s.podUID,
		&s.issueID, &s.agent.ID, &s.agent.Name, &s.agent.Handle, &s.agent.Owner.Sub, &s.agent.Owner.Name, &s.startedAt, &s.stopped, &s.reviewing, &s.leaseUntil,
		&s.title, &s.description, &s.digest, &s.inputBytes, &s.titleBytes, &s.admitted, &s.commentID, &claimUntil)
	s.Sandbox.ExpiresAt = expires.Time
	s.ClaimUntil = claimUntil.Time
	if err == nil && s.stopped == "" && t.Ergo != nil &&
		(s.titleBytes != len(s.title) || !t.approvedInput(s.issueID, s.title, s.description, s.digest)) {
		s.stopped = "sandbox_revoked"
	}
	return s, err
}

func (t *Tx) failSandbox(s sandboxState, reason string) error {
	if s.stopped == "terminal" {
		return nil
	}
	if s.stopped != "" {
		reason = s.stopped
	}
	return t.closeRun(s.RunID, "failed", reason, s.agent.Person())
}

// ClaimSandboxJob is called in InWorkspace(write=true). No lock spans a
// Platform call. A lost create can recover the same incarnation by Run ID;
// losing an exec claim instead consumes the attempt, even before first contact.
func (t *Tx) ClaimSandboxJob() (SandboxJob, error) {
	if !t.workspaceLocked {
		return SandboxJob{}, httpx.Forbidden()
	}
	for {
		now := t.now()
		s, err := t.sandboxState(now, `NOT reviewing AND (
   (coalesce(claim_until,retry_at,'-infinity') <= $3)
   OR (action='exec' AND stopped <> '')
 ) ORDER BY coalesce(retry_at,started_at),run_id LIMIT 1`)
		if errors.Is(err, sql.ErrNoRows) {
			return SandboxJob{}, nil
		}
		if err != nil {
			return SandboxJob{}, err
		}
		// Platform create keys live for 24h. Leave a safety margin so a
		// dispatcher returning after an outage cannot create a second Sandbox.
		tooLate := s.Action == SandboxCreate && !now.Before(s.startedAt.Add(23*time.Hour))
		if s.stopped != "" || tooLate || (s.Action == SandboxExec && s.Claim != "") {
			reason := "sandbox_exec_lost"
			if tooLate {
				reason = "sandbox_create_timeout"
			}
			if err := t.failSandbox(s, reason); err != nil {
				return SandboxJob{}, err
			}
			if s.Sandbox.ID != "" {
				s.Action = SandboxDelete
			} else if tooLate && t.Ergo != nil && (s.Claim != "" || s.uncertain) {
				// Replay can no longer prove absence. Retain the unresolved
				// reservation for inspection; never create a replacement.
				if err := t.Exec(`UPDATE tracker_sandbox_run SET create_uncertain=true,claim=NULL,claim_until=NULL,retry_at='infinity' WHERE run_id=$1`, s.RunID); err != nil {
					return SandboxJob{}, err
				}
				continue
			} else if tooLate || (s.Claim == "" && !s.uncertain) {
				// Revoked before any create. An ambiguous create, in contrast,
				// must be recovered so its result can be deleted, never executed.
				if err := t.Exec(`UPDATE tracker_sandbox_run SET action='done',claim=NULL,claim_until=NULL,retry_at=NULL WHERE run_id=$1`, s.RunID); err != nil {
					return SandboxJob{}, err
				}
				continue
			}
		}
		lease := time.Minute
		if s.Action == SandboxExec {
			lease = 6 * time.Minute
		}
		s.RecoverOnly = s.Action == SandboxCreate && (s.stopped != "" || (t.Ergo != nil && (s.uncertain || s.Claim != "")))
		s.Claim = ulid.Make().String()
		s.ClaimUntil = now.Add(lease)
		if t.Ergo != nil && !s.RecoverOnly && s.Action != SandboxDelete {
			for _, cutoff := range []time.Time{t.Ergo.ExpiresAt, s.leaseUntil, s.Sandbox.ExpiresAt} {
				if !cutoff.IsZero() && cutoff.Before(s.ClaimUntil) {
					s.ClaimUntil = cutoff.UTC().Truncate(time.Microsecond)
				}
			}
		}
		if err := t.Exec(`UPDATE tracker_sandbox_run SET action=$2,claim=$3,claim_until=$4,retry_at=NULL,
 create_uncertain=create_uncertain OR (action='create' AND claim IS NOT NULL) WHERE run_id=$1`, s.RunID, s.Action, s.Claim, s.ClaimUntil); err != nil {
			return SandboxJob{}, err
		}
		return s.SandboxJob, nil
	}
}

// CompleteSandboxJob accepts only the current unexpired claim. The trusted
// dispatcher reports exec retry only if no command was submitted. A successful
// console exit is never a substitute for the agent finishing its own Run.
func (t *Tx) CompleteSandboxJob(job SandboxJob, instance SandboxInstance, result string) error {
	if !t.workspaceLocked {
		return httpx.Forbidden()
	}
	now := t.now()
	s, err := t.sandboxState(now, `run_id=$7 AND action=$8 AND claim=$9 AND claim_until > $3`, job.RunID, job.Action, job.Claim)
	if errors.Is(err, sql.ErrNoRows) {
		return httpx.Conflict("The sandbox job claim is no longer current")
	}
	if err != nil {
		return err
	}
	if t.Ergo != nil && (!s.ClaimUntil.Equal(job.ClaimUntil) || job.RecoverOnly != (s.Action == SandboxCreate && s.uncertain) ||
		s.Sandbox.ID != job.Sandbox.ID || s.Sandbox.AssignmentID != job.Sandbox.AssignmentID || !s.Sandbox.ExpiresAt.Equal(job.Sandbox.ExpiresAt)) {
		return httpx.Conflict("The sandbox job claim is no longer current")
	}
	if result != "ok" && result != "failed" && result != "retry" && result != "missing" && !(s.Action == SandboxCreate && result == "deferred") {
		return invalid("Invalid sandbox job result")
	}
	next := "done"
	var retryAt *time.Time
	retry := func() {
		next = s.Action
		retryAt = new(now.Add(5 * time.Second))
	}
	switch s.Action {
	case SandboxCreate:
		switch result {
		case "retry":
			s.uncertain = true
			retry()
		case "deferred":
			if s.stopped == "" || s.uncertain {
				retry()
			} else if err := t.failSandbox(s, "sandbox_revoked"); err != nil {
				return err
			}
		case "ok":
			if instance.ID == "" || !sandboxAssignmentID.MatchString(instance.AssignmentID) || instance.ExpiresAt.IsZero() {
				return invalid("Invalid sandbox instance")
			}
			if err := t.Exec(`UPDATE tracker_sandbox_run SET sandbox_id=$2,assignment_id=$3,expires_at=$4 WHERE run_id=$1`, s.RunID, instance.ID, instance.AssignmentID, instance.ExpiresAt); err != nil {
				return err
			}
			if s.stopped == "" && instance.ExpiresAt.After(now) {
				next = SandboxExec
			} else {
				next = SandboxDelete
				if err := t.failSandbox(s, "sandbox_expired"); err != nil {
					return err
				}
			}
		default:
			if err := t.failSandbox(s, "sandbox_create_failed"); err != nil {
				return err
			}
			// A later refusal (including a rotating credential) says nothing
			// about a prior lost response. Only replay-only absence closes it.
			if s.uncertain && result != "missing" {
				retry()
			}
		}
	case SandboxExec:
		if result == "retry" && s.stopped == "" && s.podUID == "" {
			retry()
		} else {
			if err := t.failSandbox(s, "sandbox_exec_failed"); err != nil {
				return err
			}
			if result != "missing" {
				next = SandboxDelete
				if s.reviewing {
					next = "review"
				}
			}
		}
	case SandboxDelete:
		if result != "ok" && result != "missing" {
			retry()
		}
	}
	return t.Exec(`UPDATE tracker_sandbox_run SET action=$2,claim=NULL,claim_until=NULL,retry_at=$3,create_uncertain=$4 WHERE run_id=$1`, s.RunID, next, retryAt, next == SandboxCreate && s.uncertain)
}
