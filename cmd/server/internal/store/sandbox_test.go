package store

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/oklog/ulid/v2"
	"github.com/stretchr/testify/require"
)

func sandboxFixture(t *testing.T) (*Store, domain.Actor, domain.Actor, *time.Time) {
	t.Helper()
	db, person, agent, _ := collaborationFixture(t)
	now := time.Date(2026, 12, 23, 1, 2, 3, 0, time.UTC)
	db.Now = func() time.Time { return now }
	db.SandboxAgent = agent.Agent.Handle
	return db, person, agent, &now
}

func claimSandbox(t *testing.T, tx *Tx, action string) SandboxJob {
	t.Helper()
	job, err := tx.ClaimSandboxJob()
	require.NoError(t, err)
	require.Equal(t, action, job.Action)
	if action == "" {
		require.Zero(t, job)
	} else {
		require.NotEmpty(t, job.Claim)
	}
	return job
}

func instanceFor(job SandboxJob, now time.Time) SandboxInstance {
	return SandboxInstance{ID: "sandbox-" + job.RunID, AssignmentID: fmt.Sprintf("%x", sha256.Sum256([]byte(job.RunID))), ExpiresAt: now.Add(time.Hour)}
}

func (job SandboxJob) caller() SandboxCaller {
	return SandboxCaller{AssignmentID: job.Sandbox.AssignmentID, PodUID: "pod-" + job.RunID, RequestID: ulid.Make().String()}
}

func createManaged(t *testing.T, tx *Tx, person, agent domain.Actor) (domain.Issue, SandboxJob) {
	t.Helper()
	issue, err := tx.CreateIssue(IssueCreate{Title: "Managed", Description: "Assigned work", Type: "task"}, person.Person, &agent.Person)
	require.NoError(t, err)
	require.NotNil(t, issue.ActiveRun)
	job := claimSandbox(t, tx, SandboxCreate)
	require.Equal(t, issue.ActiveRun.ID, job.RunID)
	return issue, job
}

func dispatchSandbox(t *testing.T, tx *Tx, create SandboxJob) SandboxJob {
	t.Helper()
	instance := instanceFor(create, tx.now())
	require.NoError(t, tx.CompleteSandboxJob(create, instance, "ok"))
	exec := claimSandbox(t, tx, SandboxExec)
	require.Equal(t, create.RunID, exec.RunID)
	require.Equal(t, instance.AssignmentID, exec.Sandbox.AssignmentID)
	return exec
}

func TestSandboxAssignmentIsOneHumanTransition(t *testing.T) {
	db, person, agent, issue := collaborationFixture(t)
	// No configured handle at issue creation; enabling it is not an assignment.
	require.Nil(t, issue.ActiveRun)
	db.SandboxAgent = agent.Agent.Handle
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		repeated, err := tx.PatchIssue(issue.ID, IssuePatch{AssigneeSub: field(agent.Sub)}, person, &agent.Person)
		require.NoError(t, err)
		require.Nil(t, repeated.ActiveRun)
		_, err = tx.PatchIssue(issue.ID, IssuePatch{AssigneeSub: Field[string]{Present: true}}, person, nil)
		require.NoError(t, err)
		self, err := tx.CreateIssue(IssueCreate{Title: "Self assigned", Type: "task"}, agent.Person, &agent.Person)
		require.NoError(t, err)
		require.Nil(t, self.ActiveRun)
		other, err := tx.CreateAgent(AgentCreate{Handle: "another", Name: "Another"}, person.Person, person)
		require.NoError(t, err)
		otherPerson := other.Person()
		ordinary, err := tx.CreateIssue(IssueCreate{Title: "Different agent", Type: "task"}, person.Person, &otherPerson)
		require.NoError(t, err)
		require.Nil(t, ordinary.ActiveRun)
		statuses, err := tx.Statuses()
		require.NoError(t, err)
		closed, err := tx.CreateIssue(IssueCreate{Title: "Already closed", Type: "task", StatusID: statuses[4].ID}, person.Person, &agent.Person)
		require.NoError(t, err)
		require.Nil(t, closed.ActiveRun)
		claimSandbox(t, tx, "")
		return nil
	}))
	assign := func(tx *Tx) error {
		_, err := tx.PatchIssue(issue.ID, IssuePatch{AssigneeSub: field(agent.Sub)}, person, &agent.Person)
		return err
	}
	rollback := errors.New("rollback assignment")
	require.ErrorIs(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		require.NoError(t, assign(tx))
		claimSandbox(t, tx, SandboxCreate)
		return rollback
	}), rollback)
	results := make(chan error, 2)
	for range 2 {
		go func() { results <- db.InWorkspace(t.Context(), "agents", true, assign) }()
	}
	for range 2 {
		require.NoError(t, <-results)
	}
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		runs, err := tx.Runs(issue.ID)
		require.NoError(t, err)
		require.Len(t, runs, 1)
		job := claimSandbox(t, tx, SandboxCreate)
		require.Equal(t, runs[0].ID, job.RunID)
		claimSandbox(t, tx, "")
		return nil
	}))
}

func TestSandboxAssignedIssueOnlyAndMandatoryReview(t *testing.T) {
	db, person, agent, now := sandboxFixture(t)
	var exec SandboxJob
	var issue domain.Issue
	var contextComment domain.Comment
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		_, err := tx.PatchWorkspace(nil, nil, nil, nil, new("direct"))
		require.NoError(t, err)
		other, err := tx.Issue("APT-1")
		require.NoError(t, err)
		_, err = tx.CreateComment(other.ID, "unrelated comment", person.Person)
		require.NoError(t, err)
		var create SandboxJob
		issue, create = createManaged(t, tx, person, agent)
		_, err = tx.PatchIssue(issue.ID, IssuePatch{ParentID: field(other.ID)}, person, nil)
		require.NoError(t, err)
		contextComment, err = tx.CreateComment(issue.ID, "relevant context", person.Person)
		require.NoError(t, err)
		deleted, err := tx.CreateComment(issue.ID, "removed text", person.Person)
		require.NoError(t, err)
		require.NoError(t, tx.DeleteComment(deleted.ID, person))
		q, err := tx.CreateRequest(issue.ID, RequestCreate{Kind: "question", Title: "Other request"}, person, nil)
		require.NoError(t, err)
		_, err = tx.AnswerRequest(q.ID, RequestAnswer{Body: "unrelated answer"}, person)
		require.NoError(t, err)
		instance := instanceFor(create, *now)
		require.NoError(t, tx.CompleteSandboxJob(create, instance, "ok"))
		_, err = tx.SandboxTarget(instance.AssignmentID)
		require.Error(t, err, "must not authorize before an exec claim")
		exec = claimSandbox(t, tx, SandboxExec)
		claimSandbox(t, tx, "")
		return nil
	}))
	require.NoError(t, db.InWorkspace(t.Context(), "agents", false, func(tx *Tx) error {
		target, err := tx.SandboxTarget(exec.Sandbox.AssignmentID)
		require.NoError(t, err)
		require.Equal(t, exec.Sandbox, target)
		_, err = tx.SandboxOperation(exec.caller(), "authorize", SandboxInput{})
		require.Error(t, err, "even token authorization requires the write lock")
		return nil
	}))
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		caller := exec.caller()
		_, err := tx.SandboxOperation(caller, "authorize", SandboxInput{})
		require.NoError(t, err)
		_, err = tx.SandboxOperation(caller, "comments", SandboxInput{Body: "replay"})
		require.ErrorContains(t, err, "already used")
		replacement := exec.caller()
		replacement.PodUID = "different-pod"
		_, err = tx.SandboxOperation(replacement, "assignment", SandboxInput{})
		require.Error(t, err)
		_, err = tx.SandboxOperation(exec.caller(), "approve", SandboxInput{})
		require.Error(t, err)
		_, err = tx.SandboxOperation(exec.caller(), "requests", SandboxInput{Kind: "review", Title: "Approve me"})
		require.Error(t, err)
		_, err = tx.HeartbeatRun(exec.RunID, nil, agent)
		require.Error(t, err, "an ordinary agent key cannot drive a managed Run")
		_, err = tx.FinishRun(exec.RunID, RunFinish{Outcome: "succeeded"}, agent)
		require.Error(t, err)
		_, err = tx.CancelRun(exec.RunID, agent)
		require.Error(t, err)
		*now = now.Add(time.Minute)
		_, err = tx.SandboxOperation(exec.caller(), "heartbeat", SandboxInput{Note: new("reading")})
		require.NoError(t, err)
		run, err := tx.Run(exec.RunID)
		require.NoError(t, err)
		require.Equal(t, "reading", run.Note)
		require.True(t, run.LeaseExpiresAt.Equal(now.Add(tx.leaseDuration())))
		_, err = tx.SandboxOperation(exec.caller(), "requests", SandboxInput{Kind: "approval", Title: "Proceed?"})
		require.NoError(t, err)
		requests, err := tx.Requests(RequestFilter{Issue: issue.ID, State: "open"})
		require.NoError(t, err)
		require.Len(t, requests, 1)
		require.Equal(t, exec.RunID, *requests[0].RunID)
		require.Equal(t, person.Sub, requests[0].To.Sub)
		_, err = tx.SandboxOperation(exec.caller(), "finish", SandboxInput{Outcome: "succeeded"})
		require.ErrorContains(t, err, "open approvals")
		_, err = tx.AnswerRequest(requests[0].ID, RequestAnswer{Option: new("approve"), Body: "Yes"}, person)
		require.NoError(t, err)
		result, err := tx.SandboxOperation(exec.caller(), "assignment", SandboxInput{})
		require.NoError(t, err)
		data, err := json.Marshal(result)
		require.NoError(t, err)
		require.JSONEq(t, fmt.Sprintf(`{"runId":%q,"issue":{"id":%q,"identifier":%q,"title":"Managed","description":"Assigned work"},"comments":[{"id":%q,"body":"relevant context"}],"answers":[{"id":%q,"title":"Proceed?","option":"approve","body":"Yes"}]}`, exec.RunID, issue.ID, issue.Identifier, contextComment.ID, requests[0].ID), string(data))
		post := exec.caller()
		_, err = tx.SandboxOperation(post, "comments", SandboxInput{Body: "My conclusion"})
		require.NoError(t, err)
		_, err = tx.SandboxOperation(post, "comments", SandboxInput{Body: "My conclusion"})
		require.Error(t, err)
		finish := exec.caller()
		_, err = tx.SandboxOperation(finish, "finish", SandboxInput{Outcome: "succeeded", Summary: "Please review"})
		require.NoError(t, err)
		_, err = tx.SandboxOperation(exec.caller(), "authorize", SandboxInput{})
		require.Error(t, err)
		require.NoError(t, tx.CompleteSandboxJob(exec, SandboxInstance{}, "ok"))
		claimSandbox(t, tx, "")
		var outcome string
		err = tx.SQL.QueryRowContext(tx.Context, `SELECT outcome FROM tracker_sandbox_audit WHERE workspace_id=$1 AND request_id=$2 AND assignment_id=$3 AND pod_uid=$4 AND run_id=$5 AND agent_id=$6 AND issue_id=$7 AND operation='finish'`, tx.WorkspaceID, finish.RequestID, finish.AssignmentID, finish.PodUID, exec.RunID, agent.AgentID, issue.ID).Scan(&outcome)
		require.NoError(t, err)
		require.Equal(t, "succeeded", outcome)
		var comments int
		require.NoError(t, tx.SQL.QueryRowContext(tx.Context, `SELECT count(*) FROM tracker_comment WHERE issue_id=$1 AND author_sub=$2`, issue.ID, agent.Sub).Scan(&comments))
		require.Equal(t, 1, comments)
		current, err := tx.Issue(issue.ID)
		require.NoError(t, err)
		require.Nil(t, current.CompletedAt)
		requests, err = tx.Requests(RequestFilter{Issue: issue.ID, State: "open"})
		require.NoError(t, err)
		require.Len(t, requests, 1)
		review := requests[0]
		require.Equal(t, "review", review.Kind)
		require.Equal(t, "Please review", review.Body)
		require.Equal(t, person.Sub, review.To.Sub)
		_, err = tx.WithdrawRequest(review.ID, agent)
		require.Error(t, err)
		_, err = tx.AnswerRequest(review.ID, RequestAnswer{Option: new("approve")}, agent)
		require.Error(t, err)
		_, err = tx.StartRun(issue.ID, RunStart{}, agent)
		require.Error(t, err)
		answered, err := tx.AnswerRequest(review.ID, RequestAnswer{Option: new("approve")}, person)
		require.NoError(t, err)
		require.Equal(t, "answered", answered.State)
		current, err = tx.Issue(issue.ID)
		require.NoError(t, err)
		require.NotNil(t, current.CompletedAt)
		remove := claimSandbox(t, tx, SandboxDelete)
		require.Equal(t, exec.Sandbox, remove.Sandbox)
		require.NoError(t, tx.CompleteSandboxJob(remove, SandboxInstance{}, "ok"))
		claimSandbox(t, tx, "")
		return nil
	}))
}

func TestSandboxCrossAssignmentAndWorkspace(t *testing.T) {
	db, person, agent, _ := sandboxFixture(t)
	var caller SandboxCaller
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		_, first := createManaged(t, tx, person, agent)
		a := dispatchSandbox(t, tx, first)
		_, second := createManaged(t, tx, person, agent)
		b := dispatchSandbox(t, tx, second)
		caller = a.caller()
		_, err := tx.SandboxOperation(caller, "authorize", SandboxInput{})
		require.NoError(t, err)
		cross := a.caller()
		cross.AssignmentID = b.Sandbox.AssignmentID
		_, err = tx.SandboxOperation(cross, "comments", SandboxInput{Body: "wrong assignment"})
		require.Error(t, err)
		_, err = tx.SandboxOperation(b.caller(), "authorize", SandboxInput{})
		require.NoError(t, err)
		_, err = tx.SandboxOperation(cross, "authorize", SandboxInput{})
		require.Error(t, err)
		return nil
	}))
	require.NoError(t, db.EnsureWorkspace(t.Context(), "other"))
	require.NoError(t, db.InWorkspace(t.Context(), "other", true, func(tx *Tx) error {
		_, err := tx.SandboxTarget(caller.AssignmentID)
		require.Error(t, err)
		_, err = tx.SandboxOperation(caller, "assignment", SandboxInput{})
		require.Error(t, err)
		claimSandbox(t, tx, "")
		return nil
	}))
}

func TestSandboxRevocationFencesInFlightExec(t *testing.T) {
	db, person, agent, now := sandboxFixture(t)
	for _, reason := range []string{"reassigned", "closed", "deleted", "disabled", "removed", "canceled", "lease_expired", "sandbox_expired"} {
		t.Run(reason, func(t *testing.T) {
			require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
				issue, create := createManaged(t, tx, person, agent)
				instance := instanceFor(create, *now)
				if reason == "sandbox_expired" {
					instance.ExpiresAt = now.Add(time.Minute)
				}
				require.NoError(t, tx.CompleteSandboxJob(create, instance, "ok"))
				exec := claimSandbox(t, tx, SandboxExec)
				_, err := tx.SandboxOperation(exec.caller(), "authorize", SandboxInput{})
				require.NoError(t, err)
				switch reason {
				case "reassigned":
					_, err = tx.PatchIssue(issue.ID, IssuePatch{AssigneeSub: field(person.Sub)}, person, &person.Person)
				case "closed":
					statuses, e := tx.Statuses()
					require.NoError(t, e)
					_, err = tx.PatchIssue(issue.ID, IssuePatch{StatusID: field(statuses[5].ID)}, person, nil)
					require.NoError(t, err)
					_, err = tx.PatchIssue(issue.ID, IssuePatch{StatusID: field(issue.StatusID)}, person, nil)
				case "deleted":
					err = tx.DeleteIssue(issue.ID, person)
				case "disabled":
					_, err = tx.PatchAgent(agent.AgentID, AgentPatch{Disabled: new(true)}, nil, person)
					require.NoError(t, err)
					_, err = tx.PatchAgent(agent.AgentID, AgentPatch{Disabled: new(false)}, nil, person)
				case "removed":
					tx.sandboxAgent = ""
				case "canceled":
					_, err = tx.CancelRun(exec.RunID, person)
				case "lease_expired":
					*now = issue.ActiveRun.LeaseExpiresAt.Add(time.Microsecond)
				case "sandbox_expired":
					*now = instance.ExpiresAt
				}
				require.NoError(t, err)
				_, err = tx.SandboxTarget(instance.AssignmentID)
				require.Error(t, err)
				for _, op := range []string{"authorize", "assignment", "comments", "heartbeat", "requests", "finish"} {
					_, err = tx.SandboxOperation(exec.caller(), op, SandboxInput{Body: "late", Kind: "question", Title: "Late?", Outcome: "succeeded"})
					require.Error(t, err, op)
				}
				remove := claimSandbox(t, tx, SandboxDelete)
				require.Error(t, tx.CompleteSandboxJob(exec, SandboxInstance{}, "ok"))
				require.NoError(t, tx.CompleteSandboxJob(remove, SandboxInstance{}, "missing"))
				claimSandbox(t, tx, "")
				if reason == "lease_expired" || reason == "sandbox_expired" {
					run, err := tx.Run(exec.RunID)
					require.NoError(t, err)
					require.Equal(t, "failed", run.State)
					require.Equal(t, reason, *run.Reason)
				}
				return nil
			}))
		})
	}
}

func TestSandboxReviewCannotBeBypassedWithAgentKeys(t *testing.T) {
	db, person, agent, _ := sandboxFixture(t)
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		_, err := tx.PatchWorkspace(nil, nil, nil, nil, new("direct"))
		require.NoError(t, err)
		statuses, err := tx.Statuses()
		require.NoError(t, err)
		issue, create := createManaged(t, tx, person, agent)
		exec := dispatchSandbox(t, tx, create)
		tryComplete := func() {
			for _, scopes := range [][]string{{"tracker:write"}, {"tracker:write", "tracker:complete"}} {
				agent.Scopes = scopes
				for _, patch := range []IssuePatch{
					{StatusID: field(statuses[4].ID)},
					{StatusID: field(statuses[5].ID)},
					{AssigneeSub: Field[string]{Present: true}},
				} {
					_, err := tx.PatchIssue(issue.ID, patch, agent, nil)
					var denied *httpx.Error
					require.ErrorAs(t, err, &denied)
					require.Equal(t, 403, denied.Status)
				}
			}
		}
		tryComplete()
		_, err = tx.SandboxOperation(exec.caller(), "finish", SandboxInput{Outcome: "succeeded"})
		require.NoError(t, err)
		tryComplete()
		requests, err := tx.Requests(RequestFilter{Issue: issue.ID, State: "open"})
		require.NoError(t, err)
		require.Len(t, requests, 1)
		_, err = tx.AnswerRequest(requests[0].ID, RequestAnswer{Option: new("approve")}, person)
		return err
	}))
}

func TestSandboxCanceledDeferredCreateCannotLaunch(t *testing.T) {
	db, person, agent, now := sandboxFixture(t)
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		_, job := createManaged(t, tx, person, agent)
		require.NoError(t, tx.CompleteSandboxJob(job, SandboxInstance{}, "deferred"))
		_, err := tx.CancelRun(job.RunID, person)
		require.NoError(t, err)
		*now = now.Add(time.Minute)
		claimSandbox(t, tx, "")
		return nil
	}))
}

func TestSandboxCreateRecoveryAndLateCleanup(t *testing.T) {
	db, person, agent, now := sandboxFixture(t)
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		unstarted, err := tx.CreateIssue(IssueCreate{Title: "Withdrawn", Type: "task"}, person.Person, &agent.Person)
		require.NoError(t, err)
		_, err = tx.CancelRun(unstarted.ActiveRun.ID, person)
		require.NoError(t, err)
		claimSandbox(t, tx, "")
		issue, first := createManaged(t, tx, person, agent)
		instance := instanceFor(first, *now)
		*now = now.Add(time.Minute)
		second := claimSandbox(t, tx, SandboxCreate)
		require.Equal(t, first.RunID, second.RunID)
		require.NotEqual(t, first.Claim, second.Claim)
		var stale *httpx.Error
		require.ErrorAs(t, tx.CompleteSandboxJob(first, instance, "ok"), &stale)
		require.Equal(t, 409, stale.Status)
		require.NoError(t, tx.CompleteSandboxJob(second, SandboxInstance{}, "retry"))
		_, err = tx.PatchIssue(issue.ID, IssuePatch{AssigneeSub: Field[string]{Present: true}}, person, nil)
		require.NoError(t, err)
		claimSandbox(t, tx, "")
		*now = now.Add(5 * time.Second)
		recovered := claimSandbox(t, tx, SandboxCreate)
		require.True(t, recovered.RecoverOnly)
		require.Equal(t, first.RunID, recovered.RunID)
		require.NoError(t, tx.CompleteSandboxJob(recovered, SandboxInstance{}, "failed"))
		*now = now.Add(5 * time.Second)
		recovered = claimSandbox(t, tx, SandboxCreate)
		require.True(t, recovered.RecoverOnly, "credential errors cannot discard an uncertain creation")
		require.NoError(t, tx.CompleteSandboxJob(recovered, instance, "ok"))
		require.Error(t, tx.CompleteSandboxJob(recovered, instance, "ok"))
		remove := claimSandbox(t, tx, SandboxDelete)
		require.Equal(t, instance.AssignmentID, remove.Sandbox.AssignmentID)
		require.NoError(t, tx.CompleteSandboxJob(remove, SandboxInstance{}, "failed"))
		claimSandbox(t, tx, "")
		*now = now.Add(5 * time.Second)
		retry := claimSandbox(t, tx, SandboxDelete)
		require.Equal(t, remove.Sandbox, retry.Sandbox)
		require.NoError(t, tx.CompleteSandboxJob(retry, SandboxInstance{}, "missing"))
		claimSandbox(t, tx, "")
		return nil
	}))
}

func TestSandboxLostCreateCannotOutliveIdempotency(t *testing.T) {
	db, person, agent, now := sandboxFixture(t)
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		issue, _ := createManaged(t, tx, person, agent)
		*now = now.Add(24 * time.Hour)
		claimSandbox(t, tx, "")
		run, err := tx.Run(issue.ActiveRun.ID)
		require.NoError(t, err)
		require.Equal(t, "failed", run.State)
		return nil
	}))
}

func TestSandboxExecCannotBeReplayedOrSucceedByExit(t *testing.T) {
	db, person, agent, now := sandboxFixture(t)
	for _, outcome := range []string{"ok", "failed", "missing", "lost", "retry-after-contact"} {
		t.Run(outcome, func(t *testing.T) {
			require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
				_, create := createManaged(t, tx, person, agent)
				first := dispatchSandbox(t, tx, create)
				require.NoError(t, tx.CompleteSandboxJob(first, SandboxInstance{}, "retry"))
				claimSandbox(t, tx, "")
				*now = now.Add(5 * time.Second)
				exec := claimSandbox(t, tx, SandboxExec)
				require.Equal(t, first.Sandbox, exec.Sandbox)
				require.Error(t, tx.CompleteSandboxJob(first, SandboxInstance{}, "ok"))
				switch outcome {
				case "lost":
					*now = now.Add(5 * time.Minute)
					claimSandbox(t, tx, "")
					*now = now.Add(time.Minute)
					require.Error(t, tx.CompleteSandboxJob(exec, SandboxInstance{}, "ok"))
				case "retry-after-contact":
					_, err := tx.SandboxOperation(exec.caller(), "authorize", SandboxInput{})
					require.NoError(t, err)
					require.NoError(t, tx.CompleteSandboxJob(exec, SandboxInstance{}, "retry"))
				default:
					require.NoError(t, tx.CompleteSandboxJob(exec, SandboxInstance{}, outcome))
				}
				if outcome != "missing" {
					remove := claimSandbox(t, tx, SandboxDelete)
					require.NoError(t, tx.CompleteSandboxJob(remove, SandboxInstance{}, "ok"))
				}
				claimSandbox(t, tx, "")
				run, err := tx.Run(exec.RunID)
				require.NoError(t, err)
				require.Equal(t, "failed", run.State)
				return nil
			}))
		})
	}
}

func TestSandboxReviewCannotCloseReassignedIssue(t *testing.T) {
	db, person, agent, now := sandboxFixture(t)
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		issue, create := createManaged(t, tx, person, agent)
		exec := dispatchSandbox(t, tx, create)
		_, err := tx.SandboxOperation(exec.caller(), "finish", SandboxInput{Outcome: "succeeded"})
		require.NoError(t, err)
		require.NoError(t, tx.CompleteSandboxJob(exec, SandboxInstance{}, "ok"))
		claimSandbox(t, tx, "")
		*now = exec.Sandbox.ExpiresAt
		remove := claimSandbox(t, tx, SandboxDelete)
		require.NoError(t, tx.CompleteSandboxJob(remove, SandboxInstance{}, "ok"))
		open, err := tx.Requests(RequestFilter{Issue: issue.ID, State: "open"})
		require.NoError(t, err)
		require.Len(t, open, 1, "cleanup must not approve or erase a human review")
		_, err = tx.PatchIssue(issue.ID, IssuePatch{AssigneeSub: Field[string]{Present: true}}, person, nil)
		require.NoError(t, err)
		current, err := tx.PatchIssue(issue.ID, IssuePatch{AssigneeSub: field(agent.Sub)}, person, &agent.Person)
		require.NoError(t, err)
		require.NotNil(t, current.ActiveRun)
		require.NotEqual(t, exec.RunID, current.ActiveRun.ID)
		_, err = tx.AnswerRequest(open[0].ID, RequestAnswer{Option: new("approve")}, person)
		require.ErrorContains(t, err, "not open")
		current, err = tx.Issue(issue.ID)
		require.NoError(t, err)
		require.Nil(t, current.CompletedAt)
		require.Equal(t, current.ActiveRun.ID, claimSandbox(t, tx, SandboxCreate).RunID)
		return nil
	}))
}
