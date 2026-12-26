package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/stretchr/testify/require"
)

type ergoFixture struct {
	db            *Store
	person, agent domain.Actor
	issue, other  domain.Issue
	now           *time.Time
}

func newErgoFixture(t *testing.T, maxRuns int) *ergoFixture {
	t.Helper()
	db, person, agent, now := sandboxFixture(t)
	f := &ergoFixture{db: db, person: person, agent: agent, now: now}
	f.write(t, func(tx *Tx) {
		var err error
		f.issue, err = tx.CreateIssue(IssueCreate{Title: "Synthetic", Description: "テスト\n\"input\"", Type: "task"}, person.Person, nil)
		require.NoError(t, err)
		f.other, err = tx.CreateIssue(IssueCreate{Title: "Second", Description: "Another question", Type: "task"}, person.Person, nil)
		require.NoError(t, err)
	})
	db.Ergo = &ergorun.Policy{
		SourceProjectID: "agents", SourceProjectUID: "source-uid", InstallationUID: "tracker-uid",
		ExecutionProjectID: "pj-exec", ExecutionProjectUID: "execution-uid", MemberUID: "member-uid",
		TemplateUID: "template-uid", BindingUID: "binding-uid", ApprovalID: "approval-a",
		AgentID: agent.AgentID, AgentHandle: db.SandboxAgent, OwnerSub: agent.Agent.Owner.Sub, DelegatorSub: person.Sub,
		MaxInputBytes: 4096, MaxRuns: maxRuns, ExpiresAt: now.Add(time.Hour), Model: ergorun.Model,
		SyntheticDataOnly: true, AllowGlobal: true, MaxCallUSDMicros: 10, BudgetUSDMicros: 100,
		ApprovedInputs: map[string]string{
			f.issue.ID: ergorun.Digest(ergorun.Prompt(f.issue.Title, f.issue.Description)),
			f.other.ID: ergorun.Digest(ergorun.Prompt(f.other.Title, f.other.Description)),
		},
	}
	require.NoError(t, db.ReconcileSandboxPolicy(t.Context(), "agents"))
	return f
}

func (f *ergoFixture) write(t *testing.T, fn func(*Tx)) {
	t.Helper()
	require.NoError(t, f.db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		fn(tx)
		return nil
	}))
}

func (f *ergoFixture) confirm(id string) IssuePatch {
	version := &f.issue.UpdatedAt
	if id == f.other.ID {
		version = &f.other.UpdatedAt
	}
	return IssuePatch{AssigneeSub: field(f.agent.Sub), ErgoInputSHA256: field(f.db.Ergo.ApprovedInputs[id]), ExpectedUpdatedAt: version}
}

func (f *ergoFixture) admission() ergorun.Admission {
	p := f.db.Ergo
	return ergorun.Admission{ApprovalID: p.ApprovalID, BindingUID: p.BindingUID, TemplateUID: p.TemplateUID, MemberUID: p.MemberUID,
		Model: ergorun.Model, InputSHA256: p.ApprovedInputs[f.issue.ID], InputBytes: len(ergorun.Prompt(f.issue.Title, f.issue.Description))}
}

func (f *ergoFixture) create(t *testing.T, tx *Tx) SandboxJob {
	t.Helper()
	current, err := tx.Issue(f.issue.ID)
	require.NoError(t, err)
	patch := f.confirm(f.issue.ID)
	patch.ExpectedUpdatedAt = &current.UpdatedAt
	assigned, err := tx.PatchIssue(f.issue.ID, patch, f.person, &f.agent.Person)
	require.NoError(t, err)
	require.NotNil(t, assigned.ActiveRun)
	job := claimSandbox(t, tx, SandboxCreate)
	require.Equal(t, assigned.ActiveRun.ID, job.RunID)
	return job
}

func (f *ergoFixture) execute(t *testing.T) SandboxJob {
	t.Helper()
	var exec SandboxJob
	f.write(t, func(tx *Tx) {
		exec = dispatchSandbox(t, tx, f.create(t, tx))
		_, err := tx.SandboxOperation(exec.caller(), "authorize", SandboxInput{})
		require.NoError(t, err)
	})
	return exec
}

func TestErgoDisclosureOneAdmissionOneAnswerAndHumanReview(t *testing.T) {
	f := newErgoFixture(t, 1)
	admission := f.admission()
	var job SandboxJob
	f.write(t, func(tx *Tx) {
		_, err := tx.PatchWorkspace(nil, nil, nil, nil, new("direct"))
		require.NoError(t, err)
		_, err = tx.CreateComment(f.issue.ID, "not disclosed", f.person.Person)
		require.NoError(t, err)
		q, err := tx.CreateRequest(f.issue.ID, RequestCreate{Kind: "question", Title: "Prior work?"}, f.person, nil)
		require.NoError(t, err)
		_, err = tx.AnswerRequest(q.ID, RequestAnswer{Body: "not disclosed"}, f.person)
		require.NoError(t, err)
		job = dispatchSandbox(t, tx, f.create(t, tx))
		require.Error(t, tx.AdmitInference(job.caller(), admission), "inference must not bind a Pod")
		bound := job.caller()
		assignment, err := tx.SandboxOperation(bound, "assignment", SandboxInput{})
		require.NoError(t, err)
		data, err := json.Marshal(assignment)
		require.NoError(t, err)
		require.JSONEq(t, fmt.Sprintf(`{"runId":%q,"issue":{"id":%q,"title":%q,"description":%q}}`, job.RunID, f.issue.ID, f.issue.Title, f.issue.Description), string(data))
		require.ErrorContains(t, tx.AdmitInference(bound, admission), "already used")
		stale := job.caller()
		stale.PodUID = "other-pod"
		require.Error(t, tx.AdmitInference(stale, admission))
		_, err = tx.SandboxOperation(job.caller(), "comments", SandboxInput{Body: "premature"})
		require.Error(t, err)
		_, err = tx.SandboxOperation(job.caller(), "heartbeat", SandboxInput{Note: new("Analyzing")})
		require.NoError(t, err)
		for _, change := range []func(*ergorun.Admission){
			func(a *ergorun.Admission) { a.InputBytes-- },
			func(a *ergorun.Admission) { a.InputSHA256 = f.db.Ergo.ApprovedInputs[f.other.ID] },
			func(a *ergorun.Admission) { a.Model = "other-model" },
			func(a *ergorun.Admission) { a.ApprovalID = "old" },
			func(a *ergorun.Admission) { a.TemplateUID = "replacement" },
			func(a *ergorun.Admission) { a.BindingUID = "replacement" },
			func(a *ergorun.Admission) { a.MemberUID = "replacement" },
		} {
			wrong := admission
			change(&wrong)
			require.Error(t, tx.AdmitInference(job.caller(), wrong))
		}
	})
	require.NoError(t, f.db.InWorkspace(t.Context(), "agents", false, func(tx *Tx) error {
		_, err := tx.SandboxTarget(job.Sandbox.AssignmentID)
		require.NoError(t, err)
		require.Error(t, tx.AdmitInference(job.caller(), admission))
		return nil
	}))
	// The live check may have succeeded twice. Only one request may win
	// under the write lock, even with distinct gateway invocation IDs.
	results := make(chan error, 2)
	for range 2 {
		go func() {
			results <- f.db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
				return tx.AdmitInference(job.caller(), admission)
			})
		}()
	}
	wins := 0
	for range 2 {
		err := <-results
		if err == nil {
			wins++
		} else {
			require.ErrorContains(t, err, "no longer available")
		}
	}
	require.Equal(t, 1, wins)
	require.NoError(t, f.db.ReconcileSandboxPolicy(t.Context(), "agents"))
	f.write(t, func(tx *Tx) {
		var admissionID string
		require.NoError(t, tx.SQL.QueryRowContext(tx.Context, `SELECT m.inference_request_id FROM tracker_sandbox_run m
 JOIN tracker_sandbox_audit a ON a.run_id=m.run_id AND a.request_id=m.inference_request_id
 WHERE m.run_id=$1 AND m.approval_id=$2 AND m.inference_at IS NOT NULL AND a.operation='admit-inference' AND a.outcome='ok'
 AND a.pod_uid=m.pod_uid AND a.assignment_id=m.assignment_id AND a.issue_id=$3`, job.RunID, admission.ApprovalID, f.issue.ID).Scan(&admissionID))
		replay := job.caller()
		replay.RequestID = admissionID
		_, err := tx.SandboxOperation(replay, "comments", SandboxInput{Body: "replay"})
		require.Error(t, err)
		require.Error(t, tx.AdmitInference(job.caller(), admission))
		for _, kind := range []string{"question", "approval", "review"} {
			_, err := tx.SandboxOperation(job.caller(), "requests", SandboxInput{Kind: kind, Title: "Allow?"})
			require.Error(t, err)
		}
		finish := SandboxInput{Outcome: "succeeded", Summary: "not the posted answer"}
		_, err = tx.SandboxOperation(job.caller(), "finish", finish)
		require.Error(t, err)
		_, err = tx.SandboxOperation(job.caller(), "comments", SandboxInput{Body: "  "})
		require.Error(t, err)
		result, err := tx.SandboxOperation(job.caller(), "comments", SandboxInput{Body: "Actual analysis"})
		require.NoError(t, err)
		_, err = tx.PatchComment(result.(map[string]string)["id"], "edited", f.agent)
		require.Error(t, err)
		_, err = tx.SandboxOperation(job.caller(), "comments", SandboxInput{Body: "second"})
		require.Error(t, err)
		_, err = tx.SandboxOperation(job.caller(), "finish", finish)
		require.NoError(t, err)
		_, err = tx.SandboxOperation(job.caller(), "assignment", SandboxInput{})
		require.Error(t, err)
		require.NoError(t, tx.CompleteSandboxJob(job, SandboxInstance{}, "ok"))
		claimSandbox(t, tx, "")
		issue, err := tx.Issue(f.issue.ID)
		require.NoError(t, err)
		require.Nil(t, issue.CompletedAt)
		require.EqualValues(t, 2, issue.CommentCount)
		requests, err := tx.Requests(RequestFilter{Issue: f.issue.ID, State: "open"})
		require.NoError(t, err)
		require.Len(t, requests, 1)
		review := requests[0]
		require.Equal(t, "review", review.Kind)
		require.Equal(t, "Actual analysis", review.Body)
		require.Equal(t, f.person.Sub, review.To.Sub)
		statuses, err := tx.Statuses()
		require.NoError(t, err)
		_, err = tx.PatchIssue(f.issue.ID, IssuePatch{StatusID: field(statuses[4].ID)}, f.person, nil)
		require.Error(t, err, "must answer the review")
		key, admin := f.person, f.person
		key.Key, admin.Sub = true, "unrelated-admin"
		_, err = tx.PatchIssue(f.issue.ID, IssuePatch{Description: field("withdraw the review")}, key, nil)
		require.Error(t, err)
		for _, actor := range []domain.Actor{key, admin, f.agent} {
			_, err = tx.AnswerRequest(review.ID, RequestAnswer{Option: new("approve")}, actor)
			require.Error(t, err)
		}
		_, err = tx.AnswerRequest(review.ID, RequestAnswer{Option: new("approve")}, f.person)
		require.NoError(t, err)
		issue, err = tx.Issue(f.issue.ID)
		require.NoError(t, err)
		require.NotNil(t, issue.CompletedAt)
		remove := claimSandbox(t, tx, SandboxDelete)
		require.Equal(t, job.Sandbox, remove.Sandbox)
		require.NoError(t, tx.CompleteSandboxJob(remove, SandboxInstance{}, "ok"))
		claimSandbox(t, tx, "")
	})
}

func TestErgoOnlyPreapprovedHumanPatchCanDelegate(t *testing.T) {
	f := newErgoFixture(t, 2)
	f.write(t, func(tx *Tx) {
		_, err := tx.CreateIssue(IssueCreate{Type: "task", Title: f.issue.Title, Description: f.issue.Description}, f.person.Person, &f.agent.Person)
		require.Error(t, err)
		_, err = tx.AgentBySubject(f.agent.Agent.Handle)
		require.Error(t, err)
		_, err = tx.StartRun("APT-1", RunStart{}, f.agent)
		require.Error(t, err, "legacy assignment cannot be turned into a managed run")
		_, err = tx.CreateComment(f.issue.ID, "as agent", f.agent.Person)
		require.Error(t, err)
		_, err = tx.CreateRequest(f.issue.ID, RequestCreate{Kind: "approval", Title: "Please approve"}, f.agent, nil)
		require.Error(t, err)
		key, other := f.person, f.person
		key.Key, other.Sub = true, "other"
		for _, actor := range []domain.Actor{key, other, f.agent} {
			_, err = tx.PatchIssue(f.issue.ID, f.confirm(f.issue.ID), actor, &f.agent.Person)
			require.Error(t, err)
		}
		for _, digest := range []Field[string]{{}, {Present: true}, field(""), field(strings.ToUpper(f.admission().InputSHA256)), field(f.admission().InputSHA256 + " ")} {
			patch := f.confirm(f.issue.ID)
			patch.ErgoInputSHA256 = digest
			_, err = tx.PatchIssue(f.issue.ID, patch, f.person, &f.agent.Person)
			require.Error(t, err)
		}
		patch := f.confirm(f.issue.ID)
		patch.ExpectedUpdatedAt = nil
		_, err = tx.PatchIssue(f.issue.ID, patch, f.person, &f.agent.Person)
		require.Error(t, err, "a matching prompt alone cannot confirm a specific revision")
		patch = f.confirm(f.issue.ID)
		patch.Title = field("different title")
		_, err = tx.PatchIssue(f.issue.ID, patch, f.person, &f.agent.Person)
		require.Error(t, err)
		unapproved, err := tx.CreateIssue(IssueCreate{Type: "task", Title: f.issue.Title, Description: f.issue.Description}, f.person.Person, nil)
		require.NoError(t, err)
		patch = f.confirm(f.issue.ID)
		patch.ExpectedUpdatedAt = &unapproved.UpdatedAt
		_, err = tx.PatchIssue(unapproved.ID, patch, f.person, &f.agent.Person)
		require.Error(t, err)
		for _, change := range []func(*ergorun.Policy){
			func(p *ergorun.Policy) { p.AgentID = "other" },
			func(p *ergorun.Policy) { p.AgentHandle = "other" },
			func(p *ergorun.Policy) { p.OwnerSub = "other" },
			func(p *ergorun.Policy) { p.SourceProjectID = "other" },
			func(p *ergorun.Policy) { p.MaxInputBytes = f.admission().InputBytes - 1 },
			func(p *ergorun.Policy) { p.MaxRuns++ },
			func(p *ergorun.Policy) { p.Drain = true },
			func(p *ergorun.Policy) { p.ExpiresAt = *f.now },
		} {
			changed := *f.db.Ergo
			change(&changed)
			tx.Ergo = &changed
			_, err = tx.PatchIssue(f.issue.ID, f.confirm(f.issue.ID), f.person, &f.agent.Person)
			require.Error(t, err)
		}
		tx.Ergo = f.db.Ergo
		claimSandbox(t, tx, "")
		issue, err := tx.Issue(f.issue.ID)
		require.NoError(t, err)
		require.Nil(t, issue.Assignee)
	})
}

func TestErgoReservationSerializedAndNeverRefunded(t *testing.T) {
	f := newErgoFixture(t, 1)
	rollback := errors.New("assignment rollback")
	require.ErrorIs(t, f.db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		f.create(t, tx)
		return rollback
	}), rollback)
	results := make(chan error, 2)
	for _, id := range []string{f.issue.ID, f.other.ID} {
		go func() {
			results <- f.db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
				_, err := tx.PatchIssue(id, f.confirm(id), f.person, &f.agent.Person)
				return err
			})
		}()
	}
	wins := 0
	for range 2 {
		err := <-results
		if err == nil {
			wins++
		} else {
			var conflict *httpx.Error
			require.ErrorAs(t, err, &conflict)
			require.Equal(t, 409, conflict.Status)
		}
	}
	require.Equal(t, 1, wins)
	f.write(t, func(tx *Tx) {
		job := claimSandbox(t, tx, SandboxCreate)
		require.NoError(t, tx.CompleteSandboxJob(job, SandboxInstance{}, "failed"))
		claimSandbox(t, tx, "")
	})
	restarted := &Store{Store: f.db.Store, Now: f.db.Now, SandboxAgent: f.db.SandboxAgent, Ergo: f.db.Ergo}
	require.NoError(t, restarted.ReconcileSandboxPolicy(t.Context(), "agents"))
	require.NoError(t, restarted.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		for _, id := range []string{f.issue.ID, f.other.ID} {
			current, err := tx.PatchIssue(id, IssuePatch{AssigneeSub: Field[string]{Present: true}}, f.person, nil)
			require.NoError(t, err)
			patch := f.confirm(id)
			patch.ExpectedUpdatedAt = &current.UpdatedAt
			_, err = tx.PatchIssue(id, patch, f.person, &f.agent.Person)
			require.ErrorContains(t, err, "allocation")
		}
		return nil
	}))
}
