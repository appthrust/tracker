package store

import (
	"database/sql"
	"errors"
	"log"
	"regexp"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
)

var sandboxAssignmentID = regexp.MustCompile(`^[0-9a-f]{64}$`)

// SandboxTarget is a read-only hint for the dispatcher's live incarnation
// check. It conveys no authority: SandboxOperation repeats the lookup after
// that call, under the workspace write lock, even for reads and token issuance.
func (t *Tx) SandboxTarget(assignmentID string) (SandboxInstance, error) {
	s, err := t.activeSandbox(assignmentID)
	return s.Sandbox, err
}

func (t *Tx) activeSandbox(assignmentID string) (sandboxState, error) {
	if t.sandboxAgent == "" || !sandboxAssignmentID.MatchString(assignmentID) {
		return sandboxState{}, httpx.Forbidden()
	}
	s, err := t.sandboxState(t.now(), `assignment_id=$7 AND stopped='' AND action='exec' AND claim_until > $3`, assignmentID)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && s.stopped != "") {
		return sandboxState{}, httpx.Forbidden()
	}
	return s, err
}

// Both gateways share a request-ID namespace. Only the Tracker gateway
// may bind an unclaimed Pod; inference must match a previous binding.
func (t *Tx) sandboxCaller(caller SandboxCaller) (sandboxState, error) {
	if !t.workspaceLocked || !domain.Text(caller.PodUID, 1, 128) || !domain.Text(caller.RequestID, 1, 128) {
		return sandboxState{}, httpx.Forbidden()
	}
	s, err := t.activeSandbox(caller.AssignmentID)
	if err != nil {
		return sandboxState{}, err
	}
	if s.podUID != "" && s.podUID != caller.PodUID {
		return sandboxState{}, httpx.Forbidden()
	}
	var replay bool
	if err := t.SQL.QueryRowContext(t.Context, `SELECT EXISTS(SELECT 1 FROM tracker_sandbox_audit WHERE workspace_id=$1 AND request_id=$2)`, t.WorkspaceID, caller.RequestID).Scan(&replay); err != nil {
		return sandboxState{}, err
	}
	if replay {
		return sandboxState{}, httpx.Conflict("The sandbox request was already used")
	}
	return s, nil
}

// AdmitInference is called only by the private inference listener after a
// fresh incarnation check. Consumption and its audit commit before the 204;
// an unknown response can never be exchanged for another authorization.
func (t *Tx) AdmitInference(caller SandboxCaller, input ergorun.Admission) error {
	p := t.Ergo
	if p == nil {
		return httpx.Forbidden()
	}
	s, err := t.sandboxCaller(caller)
	if err != nil {
		return err
	}
	if s.podUID == "" || input != (ergorun.Admission{
		ApprovalID: p.ApprovalID, BindingUID: p.BindingUID, TemplateUID: p.TemplateUID, MemberUID: p.MemberUID,
		Model: ergorun.Model, InputSHA256: s.digest, InputBytes: s.inputBytes,
	}) {
		return httpx.Forbidden()
	}
	now := t.now()
	var id string
	err = t.SQL.QueryRowContext(t.Context, `UPDATE tracker_sandbox_run SET inference_request_id=$2,inference_at=$3
 WHERE run_id=$1 AND inference_request_id IS NULL AND claim_until>$3 AND expires_at>$3 RETURNING run_id`, s.RunID, caller.RequestID, now).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return httpx.Conflict("The inference grant is no longer available")
	}
	if err != nil {
		return err
	}
	return t.auditSandbox(s, caller, "admit-inference", "ok")
}

func (t *Tx) SandboxOperation(caller SandboxCaller, operation string, input SandboxInput) (any, error) {
	s, err := t.sandboxCaller(caller)
	if err != nil {
		return nil, err
	}
	response, err := t.applySandboxOperation(s, caller, operation, input)
	if err != nil {
		// A rejected operation rolls back. Keep its correlation outside the
		// transaction, without logging a body, credential or database error.
		log.Printf("tracker sandbox: request_id=%q assignment=%q agent=%q run=%q issue=%q operation=%q outcome=denied", caller.RequestID, caller.AssignmentID, s.agent.ID, s.RunID, s.issueID, operation)
		return nil, err
	}
	outcome := "ok"
	if operation == "finish" {
		outcome = input.Outcome
	}
	if err := t.auditSandbox(s, caller, operation, outcome); err != nil {
		return nil, err
	}
	return response, nil
}

func (t *Tx) auditSandbox(s sandboxState, caller SandboxCaller, operation, outcome string) error {
	return t.Exec(`INSERT INTO tracker_sandbox_audit(workspace_id,request_id,assignment_id,pod_uid,agent_id,run_id,issue_id,operation,outcome,at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, t.WorkspaceID, caller.RequestID, caller.AssignmentID, caller.PodUID, s.agent.ID, s.RunID, s.issueID, operation, outcome, t.now())
}

func (t *Tx) applySandboxOperation(s sandboxState, caller SandboxCaller, operation string, input SandboxInput) (any, error) {
	if t.Ergo != nil && s.podUID == "" && operation != "authorize" && operation != "assignment" {
		return nil, httpx.Forbidden()
	}
	if s.podUID == "" {
		// Bind once, including on /authorize. A Pod already associated with
		// another assignment may not bootstrap a second Run.
		var bound string
		err := t.SQL.QueryRowContext(t.Context, `UPDATE tracker_sandbox_run SET pod_uid=$2 WHERE run_id=$1 AND pod_uid IS NULL
 AND NOT EXISTS(SELECT 1 FROM tracker_sandbox_run WHERE pod_uid=$2) RETURNING pod_uid`, s.RunID, caller.PodUID).Scan(&bound)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, httpx.Forbidden()
		}
		if err != nil {
			return nil, err
		}
	}
	// Scope the existing Run paths to this call. The caller cannot select an
	// actor, issue, Run, recipient, link, review policy or completion status.
	scoped := *t
	scoped.sandboxRun = s.RunID
	actor := domain.Actor{Person: s.agent.Person(), Kind: "agent", AgentID: s.agent.ID}
	switch operation {
	case "authorize":
		return nil, nil
	case "assignment":
		if t.Ergo != nil {
			return map[string]any{"runId": s.RunID, "issue": map[string]string{
				"id": s.issueID, "title": s.title, "description": s.description,
			}}, nil
		}
		return t.sandboxAssignment(s)
	case "comments":
		if t.Ergo != nil && (!s.admitted || s.commentID != "") {
			return nil, httpx.Forbidden()
		}
		comment, err := scoped.CreateComment(s.issueID, input.Body, actor.Person)
		if err != nil {
			return nil, err
		}
		if t.Ergo != nil {
			if err := t.Exec(`UPDATE tracker_sandbox_run SET output_comment_id=$2 WHERE run_id=$1`, s.RunID, comment.ID); err != nil {
				return nil, err
			}
		}
		return map[string]string{"id": comment.ID}, nil
	case "heartbeat":
		run, err := scoped.HeartbeatRun(s.RunID, input.Note, actor)
		if err != nil {
			return nil, err
		}
		return map[string]any{"runId": run.ID, "state": run.State, "leaseExpiresAt": run.LeaseExpiresAt}, nil
	case "requests":
		if t.Ergo != nil {
			return nil, httpx.Forbidden()
		}
		request, err := scoped.CreateRequest(s.issueID, RequestCreate{Kind: input.Kind, Title: input.Title, Body: input.Body, Options: input.Options, RunID: &s.RunID}, actor, nil)
		if err != nil {
			return nil, err
		}
		return map[string]string{"id": request.ID, "state": request.State}, nil
	case "finish":
		if t.Ergo != nil {
			// The single posted answer is also the human review payload.
			// Do not give the agent a second, independent output channel.
			input.Summary = ""
			if input.Outcome == "succeeded" {
				if s.commentID == "" {
					return nil, httpx.Forbidden()
				}
				err := t.SQL.QueryRowContext(t.Context, `SELECT body FROM tracker_comment
 WHERE id=$1 AND issue_id=$2 AND author_sub=$3 AND deleted_at IS NULL`, s.commentID, s.issueID, actor.Sub).Scan(&input.Summary)
				if errors.Is(err, sql.ErrNoRows) {
					return nil, httpx.Forbidden()
				}
				if err != nil {
					return nil, err
				}
			}
		}
		run, err := scoped.FinishRun(s.RunID, RunFinish{Outcome: input.Outcome, Summary: input.Summary}, actor)
		if err != nil {
			return nil, err
		}
		return map[string]string{"runId": run.ID, "state": run.State}, nil
	default:
		return nil, httpx.Forbidden()
	}
}

type sandboxComment struct {
	ID   string `json:"id"`
	Body string `json:"body"`
}

type sandboxAnswer struct {
	ID     string  `json:"id"`
	Title  string  `json:"title"`
	Option *string `json:"option"`
	Body   string  `json:"body"`
}

type sandboxAssignment struct {
	RunID string `json:"runId"`
	Issue struct {
		ID          string `json:"id"`
		Identifier  string `json:"identifier"`
		Title       string `json:"title"`
		Description string `json:"description"`
	} `json:"issue"`
	Comments []sandboxComment `json:"comments"`
	Answers  []sandboxAnswer  `json:"answers"`
}

// Do not serialize Issue or Timeline: those also contain other issues, actor
// profiles, links, and history. Keep the most recent discussion and this Run's
// answers under 1 MiB even with 6x JSON escaping of the 50 KiB description,
// 60 KiB of comments and 44 KiB of answers (including titles and options).
func (t *Tx) sandboxAssignment(s sandboxState) (*sandboxAssignment, error) {
	out := sandboxAssignment{RunID: s.RunID, Comments: []sandboxComment{}, Answers: []sandboxAnswer{}}
	issue := &out.Issue
	err := t.SQL.QueryRowContext(t.Context, `SELECT i.id,w.key||'-'||i.number,i.title,i.description FROM tracker_issue i
 JOIN tracker_workspace w ON w.id=i.workspace_id WHERE i.workspace_id=$1 AND i.id=$2 AND i.deleted_at IS NULL`, t.WorkspaceID, s.issueID).Scan(&issue.ID, &issue.Identifier, &issue.Title, &issue.Description)
	if err != nil {
		return nil, err
	}
	rows, err := t.SQL.QueryContext(t.Context, `SELECT id,body FROM tracker_comment WHERE issue_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC,id DESC LIMIT 100`, s.issueID)
	if err != nil {
		return nil, err
	}
	remaining := 60 << 10
	for rows.Next() {
		var c sandboxComment
		if err := rows.Scan(&c.ID, &c.Body); err != nil {
			rows.Close()
			return nil, err
		}
		remaining -= len(c.Body)
		if remaining < 0 {
			break
		}
		out.Comments = append(out.Comments, c)
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows, err = t.SQL.QueryContext(t.Context, `SELECT id,title,answer_option,answer_body FROM tracker_request
 WHERE issue_id=$1 AND run_id=$2 AND state='answered' ORDER BY answered_at DESC,id DESC LIMIT 100`, s.issueID, s.RunID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	remaining = 44 << 10
	for rows.Next() {
		var a sandboxAnswer
		if err := rows.Scan(&a.ID, &a.Title, &a.Option, &a.Body); err != nil {
			return nil, err
		}
		remaining -= len(a.Title) + len(a.Body)
		if a.Option != nil {
			remaining -= len(*a.Option)
		}
		if remaining < 0 {
			break
		}
		out.Answers = append(out.Answers, a)
	}
	return &out, rows.Err()
}
