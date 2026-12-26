package store

import (
	"context"
	"encoding/json"
	"time"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
)

// The dispatch authority survives withdrawal for cleanup only. The full
// policy (including approved inputs, allocation and expiry) must match for
// any other use. Normalize time zones and exclude only the drain switch.
type ergoAuthority struct {
	route, policy string
	live          bool
}

func (t *Tx) ergoAuthority(now time.Time) (ergoAuthority, error) {
	if t.Ergo == nil {
		return ergoAuthority{}, nil
	}
	p := *t.Ergo
	if p.SourceProjectID != t.WorkspaceID || p.ApprovalID == "" {
		return ergoAuthority{}, httpx.Forbidden()
	}
	live := !p.Drain && now.Before(p.ExpiresAt) && p.AgentHandle == t.sandboxAgent && t.sandboxAgent != "" &&
		p.Model == ergorun.Model && p.SyntheticDataOnly && p.AllowGlobal && (t.ergoDraining == nil || !t.ergoDraining())
	p.Drain = false
	p.ExpiresAt = p.ExpiresAt.UTC()
	policy, err := json.Marshal(p)
	if err != nil {
		return ergoAuthority{}, err
	}
	// These pins are validated as DNS labels by LoadPolicy.
	route := p.ApprovalID + "|" + p.SourceProjectID + "|" + p.SourceProjectUID + "|" + p.InstallationUID + "|" +
		p.ExecutionProjectID + "|" + p.ExecutionProjectUID + "|" + p.MemberUID + "|" + p.BindingUID + "|" + p.TemplateUID
	return ergoAuthority{route: ergorun.Digest(route), policy: ergorun.Digest(ergorun.PromptVersion + "|" + string(policy)), live: live}, nil
}

func (t *Tx) bindApproval(auth ergoAuthority, now time.Time) error {
	p := t.Ergo
	return t.Exec(`INSERT INTO tracker_sandbox_approval(id,workspace_id,route_sha256,policy_sha256,agent_id,owner_sub,delegator_sub,model,prompt_version,revoked_at)
 SELECT $2,id,$3,$4,$5,$6,$7,$8,$9,CASE WHEN $10 THEN NULL ELSE $11::timestamptz END FROM tracker_workspace WHERE id=$1
 ON CONFLICT DO NOTHING`, t.WorkspaceID, p.ApprovalID, auth.route, auth.policy, p.AgentID, p.OwnerSub, p.DelegatorSub, ergorun.Model, ergorun.PromptVersion, auth.live, now)
}

// ReconcileSandboxPolicy fences previous revisions before serving, including
// when the private listener is disabled. It never hands their instances to a
// different dispatcher. A missing workspace has no assignments to revoke.
func (s *Store) ReconcileSandboxPolicy(ctx context.Context, workspace string) error {
	return s.InWorkspace(ctx, workspace, true, func(t *Tx) error {
		now := t.now()
		auth, err := t.ergoAuthority(now)
		if err != nil {
			return err
		}
		id := ""
		if t.Ergo != nil {
			id = t.Ergo.ApprovalID
		}
		// A delayed drain notification from a retired Revision must not
		// revoke its successor. Only a new approval or explicit shutdown can.
		if err := t.Exec(`UPDATE tracker_sandbox_approval SET revoked_at=$2 WHERE workspace_id=$1 AND revoked_at IS NULL
 AND (NOT $3 OR policy_sha256<>$4)
 AND (id=$5 OR NOT EXISTS (SELECT 1 FROM tracker_sandbox_approval old WHERE old.workspace_id=$1 AND old.id=$5))`,
			workspace, now, auth.live, auth.policy, id); err != nil {
			return err
		}
		if t.Ergo != nil {
			if err := t.bindApproval(auth, now); err != nil {
				return err
			}
		}
		rows, err := t.SQL.QueryContext(t.Context, `SELECT r.id,a.id,a.name,a.handle,a.owner_sub,a.owner_name
 FROM tracker_sandbox_run m JOIN tracker_run r ON r.id=m.run_id JOIN tracker_issue i ON i.id=r.issue_id
 JOIN tracker_agent a ON a.id=r.agent_id AND a.workspace_id=i.workspace_id
 LEFT JOIN tracker_sandbox_approval p ON p.id=m.approval_id AND p.workspace_id=i.workspace_id
 WHERE i.workspace_id=$1 AND m.action<>'done' AND r.state IN ('running','waiting')
 AND (p.revoked_at IS NOT NULL OR (m.approval_id IS NULL AND $2)) ORDER BY r.id`, workspace, t.Ergo != nil)
		if err != nil {
			return err
		}
		var stale []sandboxState
		for rows.Next() {
			var job sandboxState
			a := &job.agent
			if err := rows.Scan(&job.RunID, &a.ID, &a.Name, &a.Handle, &a.Owner.Sub, &a.Owner.Name); err != nil {
				rows.Close()
				return err
			}
			stale = append(stale, job)
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for _, job := range stale {
			if err := t.failSandbox(job, "sandbox_revoked"); err != nil {
				return err
			}
			// Anything which might have been created must remain recoverable.
			if err := t.Exec(`UPDATE tracker_sandbox_run SET action='done',retry_at=NULL
 WHERE run_id=$1 AND action='create' AND claim IS NULL AND NOT create_uncertain`, job.RunID); err != nil {
				return err
			}
		}
		return nil
	})
}

// Only the same human may confirm a new assignment of a pre-existing issue.
// A confirmation is neither a reusable grant nor a means to edit the input.
func (t *Tx) approveErgo(old, item *domain.Issue, input *IssuePatch, actor domain.Actor, sandbox domain.Actor) error {
	p := t.Ergo
	// PatchIssue compares the supplied revision before applying any fields.
	if !t.workspaceLocked || input.ExpectedUpdatedAt == nil || actor.Key || actor.Kind != "person" || actor.Sub != p.DelegatorSub ||
		sandbox.AgentID != p.AgentID || sandbox.Agent.Handle != p.AgentHandle || sandbox.Agent.Owner.Sub != p.OwnerSub ||
		!input.AssigneeSub.Present || input.AssigneeSub.Value == nil || *input.AssigneeSub.Value != sandbox.Sub ||
		!input.ErgoInputSHA256.Present || input.ErgoInputSHA256.Value == nil || old.Title != item.Title || old.Description != item.Description {
		return httpx.Forbidden()
	}
	now := t.now()
	auth, err := t.ergoAuthority(now)
	if err != nil {
		return err
	}
	if !auth.live || !t.approvedInput(old.ID, old.Title, old.Description, *input.ErgoInputSHA256.Value) {
		return httpx.Forbidden()
	}
	if err := t.bindApproval(auth, now); err != nil {
		return err
	}
	// Every managed Run reserves its entire cost until the approval retires,
	// including failed, canceled and ambiguous attempts. Serialize under the
	// workspace lock, and never overlap a previous incarnation's cleanup.
	var current, busy bool
	var used int
	err = t.SQL.QueryRowContext(t.Context, `SELECT
 EXISTS(SELECT 1 FROM tracker_sandbox_approval WHERE workspace_id=$1 AND id=$2 AND policy_sha256=$3 AND revoked_at IS NULL),
 EXISTS(SELECT 1 FROM tracker_sandbox_run m JOIN tracker_run r ON r.id=m.run_id JOIN tracker_issue i ON i.id=r.issue_id
        WHERE i.workspace_id=$1 AND m.action<>'done'),
 (SELECT count(*) FROM tracker_sandbox_run WHERE approval_id=$2)`, t.WorkspaceID, p.ApprovalID, auth.policy).Scan(&current, &busy, &used)
	if err != nil {
		return err
	}
	if !current {
		return httpx.Forbidden()
	}
	if busy || used >= p.MaxRuns {
		return httpx.Conflict("The sandbox run allocation is unavailable")
	}
	return nil
}

func (t *Tx) approvedInput(id, title, description, digest string) bool {
	if digest == "" || t.Ergo.ApprovedInputs[id] != digest {
		return false
	}
	prompt := ergorun.Prompt(title, description)
	return len(prompt) <= t.Ergo.MaxInputBytes && ergorun.Digest(prompt) == digest
}

func (t *Tx) ergoRun(id string) (bool, error) {
	var strict bool
	err := t.SQL.QueryRowContext(t.Context, `SELECT EXISTS(SELECT 1 FROM tracker_sandbox_run WHERE run_id=$1 AND approval_id IS NOT NULL)`, id).Scan(&strict)
	return strict, err
}

func (t *Tx) ergoAgent(sub string) bool {
	return t.Ergo != nil && sub == "agent:"+t.Ergo.AgentID
}
