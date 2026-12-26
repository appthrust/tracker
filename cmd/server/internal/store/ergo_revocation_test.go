package store

import (
	"testing"
	"time"

	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/stretchr/testify/require"
)

func TestErgoRevocationFencesDelayedGatewayOperations(t *testing.T) {
	for _, change := range []string{"reassigned", "owner", "input", "disabled", "expired-claim", "changed-before-disclosure", "changed-after-admission", "drain"} {
		t.Run(change, func(t *testing.T) {
			f := newErgoFixture(t, 2)
			exec := f.execute(t)
			admission := f.admission()
			// The private handler has already resolved its live-check target.
			// The mutation below commits while the check is in flight.
			f.write(t, func(tx *Tx) {
				_, err := tx.SandboxTarget(exec.Sandbox.AssignmentID)
				require.NoError(t, err)
				if change == "changed-after-admission" || change == "reassigned" || change == "drain" {
					require.NoError(t, tx.AdmitInference(exec.caller(), admission))
				}
			})
			f.write(t, func(tx *Tx) {
				switch change {
				case "reassigned":
					_, err := tx.PatchIssue(f.issue.ID, IssuePatch{AssigneeSub: Field[string]{Present: true}}, f.person, nil)
					require.NoError(t, err)
				case "owner":
					for _, person := range []domain.Person{{Sub: "other", Name: "Other"}, f.person.Person} {
						_, err := tx.PatchAgent(f.agent.AgentID, AgentPatch{OwnerSub: &person.Sub}, &person, f.person)
						require.NoError(t, err)
					}
				case "input":
					for _, value := range []string{"changed", f.issue.Title} {
						_, err := tx.PatchIssue(f.issue.ID, IssuePatch{Title: field(value)}, f.person, nil)
						require.NoError(t, err)
					}
				case "disabled":
					for _, disabled := range []bool{true, false} {
						_, err := tx.PatchAgent(f.agent.AgentID, AgentPatch{Disabled: &disabled}, nil, f.person)
						require.NoError(t, err)
					}
				case "expired-claim":
					*f.now = exec.ClaimUntil
				case "changed-before-disclosure", "changed-after-admission":
					// A writer that doesn't use PatchIssue must still be caught at read time.
					require.NoError(t, tx.Exec(`UPDATE tracker_issue SET description='replaced' WHERE id=$1`, f.issue.ID))
				case "drain":
					f.db.ErgoDraining = func() bool { return true }
				}
			})
			f.write(t, func(tx *Tx) {
				_, err := tx.SandboxTarget(exec.Sandbox.AssignmentID)
				require.Error(t, err)
				require.Error(t, tx.AdmitInference(exec.caller(), admission))
				for _, op := range []string{"authorize", "assignment", "heartbeat", "comments", "finish"} {
					_, err = tx.SandboxOperation(exec.caller(), op, SandboxInput{Body: "late", Outcome: "succeeded"})
					require.Error(t, err, op)
				}
				if change == "changed-before-disclosure" || change == "changed-after-admission" {
					// The assignment is revoked even though the SQL writer bypassed the
					// application-level cancellation and the dispatch claim hasn't expired.
					require.NoError(t, tx.CompleteSandboxJob(exec, SandboxInstance{}, "ok"))
				}
				remove := claimSandbox(t, tx, SandboxDelete)
				require.Equal(t, exec.Sandbox, remove.Sandbox)
				require.Error(t, tx.CompleteSandboxJob(exec, SandboxInstance{}, "ok"))
				require.NoError(t, tx.CompleteSandboxJob(remove, SandboxInstance{}, "missing"))
				issue, err := tx.Issue(f.issue.ID)
				require.NoError(t, err)
				require.Zero(t, issue.CommentCount)
				require.Zero(t, issue.OpenRequestCount)
				require.Nil(t, issue.ActiveRun)
			})
		})
	}
}

func TestErgoPolicyCutoffIsDurableAndCleanupStaysWithOriginalAuthority(t *testing.T) {
	for _, change := range []string{"drain", "disabled", "legacy", "new-approval", "same-id-different-policy"} {
		t.Run(change, func(t *testing.T) {
			f := newErgoFixture(t, 2)
			exec := f.execute(t)
			f.write(t, func(tx *Tx) {
				_, err := tx.PatchIssue(f.other.ID, f.confirm(f.other.ID), f.person, &f.agent.Person)
				require.ErrorContains(t, err, "allocation", "two reservations fit the budget but only one may run")
				require.NoError(t, tx.AdmitInference(exec.caller(), f.admission()))
				_, err = tx.SandboxOperation(exec.caller(), "comments", SandboxInput{Body: "accepted before withdrawal"})
				require.NoError(t, err)
			})
			policy := *f.db.Ergo
			replacement := &Store{Store: f.db.Store, Now: f.db.Now, SandboxAgent: f.db.SandboxAgent, Ergo: &policy}
			switch change {
			case "drain":
				policy.Drain = true
			case "disabled":
				replacement.Ergo, replacement.SandboxAgent = nil, ""
			case "legacy":
				replacement.Ergo = nil
			case "new-approval":
				policy.ApprovalID = "approval-b"
				policy.ExecutionProjectUID = "other-execution-uid"
			case "same-id-different-policy":
				policy.MaxRuns++
			}
			require.NoError(t, replacement.ReconcileSandboxPolicy(t.Context(), "agents"))
			require.NoError(t, replacement.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
				_, err := tx.SandboxOperation(exec.caller(), "assignment", SandboxInput{})
				require.Error(t, err)
				if change == "disabled" || change == "legacy" || change == "new-approval" {
					claimSandbox(t, tx, "")
					require.Error(t, tx.CompleteSandboxJob(exec, SandboxInstance{}, "ok"))
				}
				return nil
			}))
			// A delayed request from the old Revision still holds the old
			// in-process policy. Its database authorization must stay revoked.
			f.write(t, func(tx *Tx) {
				_, err := tx.SandboxOperation(exec.caller(), "finish", SandboxInput{Outcome: "succeeded"})
				require.Error(t, err)
				issue, err := tx.Issue(f.issue.ID)
				require.NoError(t, err)
				require.EqualValues(t, 1, issue.CommentCount)
				require.Zero(t, issue.OpenRequestCount)
				require.Nil(t, issue.ActiveRun)
				remove := claimSandbox(t, tx, SandboxDelete)
				require.Equal(t, exec.Sandbox, remove.Sandbox)
				require.NoError(t, tx.CompleteSandboxJob(remove, SandboxInstance{}, "ok"))
				_, err = tx.PatchIssue(f.other.ID, f.confirm(f.other.ID), f.person, &f.agent.Person)
				require.Error(t, err, "an old revision may not spend the unused second reservation")
			})
		})
	}
}

func TestErgoNeverAdoptsSameProjectRun(t *testing.T) {
	f := newErgoFixture(t, 2)
	legacy := &Store{Store: f.db.Store, Now: f.db.Now, SandboxAgent: f.db.SandboxAgent}
	require.NoError(t, legacy.ReconcileSandboxPolicy(t.Context(), "agents"))
	var exec SandboxJob
	require.NoError(t, legacy.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		_, create := createManaged(t, tx, f.person, f.agent)
		exec = dispatchSandbox(t, tx, create)
		_, err := tx.SandboxOperation(exec.caller(), "assignment", SandboxInput{})
		require.NoError(t, err)
		require.Error(t, tx.AdmitInference(exec.caller(), f.admission()))
		return nil
	}))
	f.db.Ergo.ApprovalID = "approval-b"
	require.NoError(t, f.db.ReconcileSandboxPolicy(t.Context(), "agents"))
	f.write(t, func(tx *Tx) {
		_, err := tx.SandboxOperation(exec.caller(), "assignment", SandboxInput{})
		require.Error(t, err)
		require.Error(t, tx.AdmitInference(exec.caller(), f.admission()))
		claimSandbox(t, tx, "")
	})
	require.NoError(t, legacy.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		_, err := tx.SandboxOperation(exec.caller(), "assignment", SandboxInput{})
		require.Error(t, err)
		_, err = tx.AgentBySubject(f.agent.Agent.Handle)
		require.Error(t, err, "an older revision cannot authenticate the newly reserved handle")
		remove := claimSandbox(t, tx, SandboxDelete)
		require.Equal(t, exec.Sandbox, remove.Sandbox)
		return tx.CompleteSandboxJob(remove, SandboxInstance{}, "ok")
	}))
}

func TestErgoExpiredCreateProofDoesNotReleaseOutstandingReservation(t *testing.T) {
	f := newErgoFixture(t, 2)
	f.write(t, func(tx *Tx) {
		first := f.create(t, tx)
		require.NoError(t, tx.CompleteSandboxJob(first, SandboxInstance{}, "retry"))
		*f.now = f.now.Add(5 * time.Second)
		recovery := claimSandbox(t, tx, SandboxCreate)
		require.True(t, recovery.RecoverOnly, "an unknown response permits lookup, not another creation")
		require.NoError(t, tx.CompleteSandboxJob(recovery, SandboxInstance{}, "failed"))
	})
	*f.now = f.now.Add(24 * time.Hour)
	f.write(t, func(tx *Tx) {
		claimSandbox(t, tx, "")
		run, err := tx.Runs(f.issue.ID)
		require.NoError(t, err)
		require.Len(t, run, 1)
		require.Equal(t, "failed", run[0].State)
	})
	f.db.Ergo.ApprovalID = "approval-b"
	f.db.Ergo.ExpiresAt = f.now.Add(time.Hour)
	require.NoError(t, f.db.ReconcileSandboxPolicy(t.Context(), "agents"))
	f.write(t, func(tx *Tx) {
		_, err := tx.PatchIssue(f.other.ID, f.confirm(f.other.ID), f.person, &f.agent.Person)
		require.ErrorContains(t, err, "allocation")
	})
}

func TestErgoRetiredPodCannotUseANewAssignment(t *testing.T) {
	f := newErgoFixture(t, 2)
	first := f.execute(t)
	f.write(t, func(tx *Tx) {
		require.NoError(t, tx.AdmitInference(first.caller(), f.admission()))
		_, err := tx.PatchIssue(f.issue.ID, IssuePatch{AssigneeSub: Field[string]{Present: true}}, f.person, nil)
		require.NoError(t, err)
		cleanup := claimSandbox(t, tx, SandboxDelete)
		require.NoError(t, tx.CompleteSandboxJob(cleanup, SandboxInstance{}, "ok"))
	})
	f.write(t, func(tx *Tx) {
		_, err := tx.PatchIssue(f.issue.ID, f.confirm(f.issue.ID), f.person, &f.agent.Person)
		require.ErrorContains(t, err, "issue has changed")
		second := dispatchSandbox(t, tx, f.create(t, tx))
		stale := second.caller()
		stale.PodUID = first.caller().PodUID
		_, err = tx.SandboxOperation(stale, "assignment", SandboxInput{})
		require.Error(t, err)
		_, err = tx.SandboxOperation(second.caller(), "assignment", SandboxInput{})
		require.NoError(t, err)
		require.Error(t, tx.AdmitInference(stale, f.admission()))
		require.Error(t, tx.AdmitInference(first.caller(), f.admission()))
		require.NoError(t, tx.AdmitInference(second.caller(), f.admission()))
	})
}

func TestErgoAmbiguousCreateDrainIsReplayOnly(t *testing.T) {
	f := newErgoFixture(t, 2)
	var first SandboxJob
	f.write(t, func(tx *Tx) {
		first = f.create(t, tx)
		require.True(t, first.ClaimUntil.Equal(f.now.Add(time.Minute)))
		extended := first
		extended.ClaimUntil = extended.ClaimUntil.Add(time.Minute)
		require.Error(t, tx.CompleteSandboxJob(extended, instanceFor(first, *f.now), "ok"))
	})
	*f.now = first.ClaimUntil
	f.db.Ergo.Drain = true
	require.NoError(t, f.db.ReconcileSandboxPolicy(t.Context(), "agents"))
	f.write(t, func(tx *Tx) {
		recovered := claimSandbox(t, tx, SandboxCreate)
		require.True(t, recovered.RecoverOnly)
		require.Equal(t, first.RunID, recovered.RunID)
		forged := recovered
		forged.RecoverOnly = false
		require.Error(t, tx.CompleteSandboxJob(forged, instanceFor(first, *f.now), "ok"))
		require.Error(t, tx.CompleteSandboxJob(first, instanceFor(first, *f.now), "ok"))
		require.NoError(t, tx.CompleteSandboxJob(recovered, instanceFor(first, *f.now), "ok"))
		remove := claimSandbox(t, tx, SandboxDelete)
		require.Equal(t, first.RunID, remove.RunID)
		require.NoError(t, tx.CompleteSandboxJob(remove, SandboxInstance{}, "ok"))
		claimSandbox(t, tx, "")
	})
}
