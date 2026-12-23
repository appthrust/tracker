package sandboxdispatch

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/appthrust/appserver-go/appserver/pgstore/testutil"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSandboxAssignmentThroughReviewAndRemoval(t *testing.T) {
	db, _ := testutil.Database(t, store.Open)
	db.SandboxAgent = "astra"
	const project = "pj-test"
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	require.NoError(t, db.EnsureWorkspace(ctx, project))
	person := domain.Actor{Person: domain.Person{Sub: "pat", Name: "Pat"}, Kind: "person", Role: "Admin"}
	var issue domain.Issue
	require.NoError(t, db.InWorkspace(ctx, project, true, func(tx *store.Tx) error {
		agent, err := tx.CreateAgent(store.AgentCreate{Handle: db.SandboxAgent, Name: "Astra", OwnerSub: person.Sub}, person.Person, person)
		if err != nil {
			return err
		}
		assignee := agent.Person()
		issue, err = tx.CreateIssue(store.IssueCreate{Title: "Investigate", Type: "task"}, person.Person, &assignee)
		return err
	}))
	instance, body := fixture()
	var created, executed, deleted atomic.Int32
	c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST " + collection:
			created.Add(1)
			w.WriteHeader(http.StatusAccepted)
			fmt.Fprintf(w, `{"resource":%s}`, body)
		case "GET " + item:
			if deleted.Load() != 0 {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			io.WriteString(w, body)
		case "POST " + console:
			executed.Add(1)
			assert.Equal(t, instance.AssignmentID, r.Header.Get("X-Sandbox-Assignment"))
			err := db.InWorkspace(ctx, project, true, func(tx *store.Tx) error {
				caller := store.SandboxCaller{AssignmentID: instance.AssignmentID, PodUID: "pod", RequestID: "read"}
				if _, err := tx.SandboxOperation(caller, "assignment", store.SandboxInput{}); err != nil {
					return err
				}
				caller.RequestID = "finish"
				_, err := tx.SandboxOperation(caller, "finish", store.SandboxInput{Outcome: "succeeded", Summary: "Review my analysis"})
				return err
			})
			assert.NoError(t, err)
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, exitOK)
		case "DELETE " + item:
			deleted.Add(1)
			assert.Equal(t, instance.AssignmentID, r.Header.Get("X-Sandbox-Assignment"))
			w.WriteHeader(http.StatusAccepted)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	})
	require.True(t, c.processOne(ctx, db))
	require.True(t, c.processOne(ctx, db))
	require.False(t, c.processOne(ctx, db), "review must not restart the agent")
	require.Zero(t, deleted.Load())
	require.NoError(t, db.InWorkspace(ctx, project, true, func(tx *store.Tx) error {
		reviews, err := tx.Requests(store.RequestFilter{State: "open", Issue: issue.ID})
		require.NoError(t, err)
		require.Len(t, reviews, 1)
		require.Equal(t, "review", reviews[0].Kind)
		_, err = tx.AnswerRequest(reviews[0].ID, store.RequestAnswer{Option: new("approve")}, person)
		return err
	}))
	require.True(t, c.processOne(ctx, db))
	require.False(t, c.processOne(ctx, db))
	require.EqualValues(t, 1, created.Load())
	require.EqualValues(t, 1, executed.Load())
	require.EqualValues(t, 1, deleted.Load())
}

func TestInterruptedExecIsCleanedNotRepeated(t *testing.T) {
	db, _ := testutil.Database(t, store.Open)
	db.SandboxAgent = "astra"
	const project = "pj-test"
	require.NoError(t, db.EnsureWorkspace(t.Context(), project))
	var issue domain.Issue
	require.NoError(t, db.InWorkspace(t.Context(), project, true, func(tx *store.Tx) error {
		person := domain.Actor{Person: domain.Person{Sub: "pat", Name: "Pat"}, Kind: "person", Role: "Admin"}
		agent, err := tx.CreateAgent(store.AgentCreate{Handle: db.SandboxAgent, Name: "Astra", OwnerSub: person.Sub}, person.Person, person)
		if err != nil {
			return err
		}
		assignee := agent.Person()
		issue, err = tx.CreateIssue(store.IssueCreate{Title: "Investigate", Type: "task"}, person.Person, &assignee)
		return err
	}))

	instance, body := fixture()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	var executions, deletions atomic.Int32
	c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST " + collection:
			w.WriteHeader(http.StatusAccepted)
			fmt.Fprintf(w, `{"resource":%s}`, body)
		case "GET " + item:
			if deletions.Load() != 0 {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			io.WriteString(w, body)
		case "POST " + console:
			executions.Add(1)
			// The assignment must already be committed and the workspace lock
			// released when the process can first contact Tracker.
			assert.NoError(t, db.InWorkspace(ctx, project, true, func(tx *store.Tx) error {
				target, err := tx.SandboxTarget(instance.AssignmentID)
				assert.Equal(t, instance.ID, target.ID)
				return err
			}))
			cancel() // Shutdown after submission but before the exit event.
		case "DELETE " + item:
			deletions.Add(1)
			w.WriteHeader(http.StatusAccepted)
		default:
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	})
	c.Run(ctx, db)
	require.ErrorIs(t, ctx.Err(), context.Canceled)
	require.True(t, c.processOne(t.Context(), db), "next worker must reclaim cleanup")
	require.False(t, c.processOne(t.Context(), db))
	require.EqualValues(t, 1, executions.Load())
	require.EqualValues(t, 1, deletions.Load())
	require.NoError(t, db.InWorkspace(t.Context(), project, false, func(tx *store.Tx) error {
		runs, err := tx.Runs(issue.ID)
		require.NoError(t, err)
		require.Len(t, runs, 1)
		require.Equal(t, "failed", runs[0].State)
		return nil
	}))
}
