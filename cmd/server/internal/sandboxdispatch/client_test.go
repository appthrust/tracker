package sandboxdispatch

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	collection = "/api/v1/projects/pj-test/sandboxes"
	item       = collection + "/sbx-test"
	console    = item + "/console/exec/stream"
	exitOK     = "event: exit\ndata: {\"exitCode\":0,\"durationMs\":12}\n\n"
)

func fixture() (store.SandboxInstance, string) {
	instance := store.SandboxInstance{
		ID: "sbx-test", AssignmentID: strings.Repeat("a", 64),
		ExpiresAt: time.Now().UTC().Add(time.Hour).Truncate(time.Second),
	}
	return instance, fmt.Sprintf(`{"id":"sbx-test","projectId":"pj-test","template":"agent","mine":true,"assignmentId":%q,"expiresAt":%q,"phase":"Running","runtime":{"ready":true},"endpoint":{"url":"https://ignored.example.test"}}`, instance.AssignmentID, instance.ExpiresAt.Format(time.RFC3339))
}

func testClient(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewTLSServer(handler)
	t.Cleanup(server.Close)
	file := filepath.Join(t.TempDir(), "token")
	require.NoError(t, os.WriteFile(file, []byte("first\n"), 0600))
	c, err := New(server.URL, "pj-test", "agent", file)
	require.NoError(t, err)
	c.http.Transport = server.Client().Transport
	return c
}

func TestCreateReplayRotationAndExec(t *testing.T) {
	instance, body := fixture()
	keys := make(chan string, 2)
	var attempts, executions atomic.Int32
	c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Empty(t, r.URL.RawQuery)
		switch r.Method + " " + r.URL.Path {
		case "POST " + collection:
			assert.Equal(t, "Bearer first", r.Header.Get("Authorization"))
			data, err := io.ReadAll(r.Body)
			assert.NoError(t, err)
			assert.JSONEq(t, `{"template":"agent"}`, string(data))
			keys <- r.Header.Get("Idempotency-Key")
			w.WriteHeader(http.StatusAccepted)
			if attempts.Add(1) == 1 {
				io.WriteString(w, `{"resource":`)
				return
			}
			fmt.Fprintf(w, `{"resource":%s}`, body)
		case "GET " + item:
			assert.Equal(t, "Bearer rotated", r.Header.Get("Authorization"))
			io.WriteString(w, body)
		case "POST " + console:
			executions.Add(1)
			assert.Equal(t, "Bearer rotated", r.Header.Get("Authorization"))
			assert.Equal(t, instance.AssignmentID, r.Header.Get("X-Sandbox-Assignment"))
			assert.Empty(t, r.Header.Get("Idempotency-Key"))
			assert.Equal(t, "text/event-stream", r.Header.Get("Accept"))
			data, err := io.ReadAll(r.Body)
			assert.NoError(t, err)
			assert.JSONEq(t, `{"command":["/tracker-agent"],"timeoutSeconds":240}`, string(data))
			w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
			io.WriteString(w, ": ready\n\nevent: output\ndata: {\"stream\":\"stdout\",\"data\":\"Zg==\"}\n\n: keepalive\n\n"+exitOK)
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	})
	_, result := c.create(t.Context(), store.SandboxJob{RunID: "run-1"})
	require.Equal(t, retry, result)
	created, result := c.create(t.Context(), store.SandboxJob{RunID: "run-1"})
	require.Equal(t, success, result)
	require.Equal(t, instance, created)
	first := <-keys
	require.NotEmpty(t, first)
	require.Equal(t, first, <-keys)
	require.NoError(t, os.WriteFile(c.tokenFile, []byte("rotated"), 0600))
	require.True(t, c.Live(t.Context(), created))
	require.Equal(t, success, c.exec(t.Context(), created))
	require.EqualValues(t, 1, executions.Load())
	require.NoError(t, os.Remove(c.tokenFile))
	require.False(t, c.Live(t.Context(), created), "must not reuse the last token")
}

func TestCreateDoesNotAdoptUnverifiedResource(t *testing.T) {
	instance, body := fixture()
	for _, bad := range []string{
		strings.Replace(body, `"mine":true`, `"mine":false`, 1),
		strings.Replace(body, instance.AssignmentID, strings.Repeat("A", 64), 1),
		strings.Replace(body, "pj-test", "pj-other", 1),
		strings.Replace(body, "sbx-test", "../other", 1),
	} {
		c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusAccepted)
			fmt.Fprintf(w, `{"resource":%s}`, bad)
		})
		created, result := c.create(t.Context(), store.SandboxJob{RunID: "run-1"})
		require.Equal(t, failed, result)
		require.Zero(t, created)
	}
}

func TestCreateDistinguishesDeferredFromLostResponse(t *testing.T) {
	for _, status := range []int{409, 429, 503, 412} {
		c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
			assert.Equal(t, status == 412, r.Header.Get("X-Sandbox-Replay-Only") == "true")
			w.WriteHeader(status)
		})
		_, result := c.create(t.Context(), store.SandboxJob{RunID: "run-1", RecoverOnly: status == 412})
		require.Equal(t, map[int]string{409: deferred, 429: deferred, 503: retry, 412: missing}[status], result)
	}
	c := testClient(t, func(http.ResponseWriter, *http.Request) { t.Error("unexpected request") })
	require.NoError(t, os.Remove(c.tokenFile))
	_, result := c.create(t.Context(), store.SandboxJob{RunID: "run-1"})
	require.Equal(t, deferred, result)
}

func TestIdentityAndReadinessBeforeExec(t *testing.T) {
	instance, body := fixture()
	for _, tc := range []struct {
		name, from, to, result string
		denyDelete             bool
	}{
		{"replacement", instance.AssignmentID, strings.Repeat("b", 64), missing, true},
		{"no assignment", instance.AssignmentID, "", failed, true},
		{"wrong owner", `"mine":true`, `"mine":false`, failed, true},
		{"wrong project", "pj-test", "pj-other", failed, true},
		{"wrong template", `"agent"`, `"other"`, failed, true},
		{"wrong ID", "sbx-test", "sbx-other", failed, true},
		{"different expiry", instance.ExpiresAt.Format(time.RFC3339), instance.ExpiresAt.Add(time.Hour).Format(time.RFC3339), failed, false},
		{"pending", "Running", "Pending", retry, false},
		{"starting", "Running", "Starting", retry, false},
		{"running but not ready", `"ready":true`, `"ready":false`, retry, false},
		{"terminated with stale readiness", "Running", "Terminated", failed, false},
		{"deleting with stale readiness", "Running", "Terminating", failed, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			response := strings.Replace(body, tc.from, tc.to, 1)
			c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
				assert.Equal(t, "GET", r.Method, "must not submit a mutation")
				assert.Equal(t, item, r.URL.Path)
				io.WriteString(w, response)
			})
			require.False(t, c.Live(t.Context(), instance))
			require.Equal(t, tc.result, c.exec(t.Context(), instance))
			if tc.denyDelete {
				require.Equal(t, tc.result, c.remove(t.Context(), store.SandboxJob{Sandbox: instance}))
			}
		})
	}
}

func TestDeleteReobservesRemovalEvenAfterExpiry(t *testing.T) {
	instance, body := fixture()
	firstExpiry := instance.ExpiresAt
	instance.ExpiresAt = time.Now().UTC().Add(-time.Minute).Truncate(time.Second)
	body = strings.Replace(body, firstExpiry.Format(time.RFC3339), instance.ExpiresAt.Format(time.RFC3339), 1)
	var reads, deletes atomic.Int32
	c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, item, r.URL.Path)
		switch r.Method {
		case "GET":
			if reads.Add(1) == 3 {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			io.WriteString(w, body)
		case "DELETE":
			assert.EqualValues(t, 1, reads.Load())
			assert.Equal(t, instance.AssignmentID, r.Header.Get("X-Sandbox-Assignment"))
			assert.NotEmpty(t, r.Header.Get("Idempotency-Key"))
			deletes.Add(1)
			w.WriteHeader(http.StatusAccepted)
		default:
			t.Errorf("unexpected method %s", r.Method)
		}
	})
	job := store.SandboxJob{Action: store.SandboxDelete, Claim: "first", Sandbox: instance}
	require.False(t, c.Live(t.Context(), instance))
	require.Equal(t, retry, c.remove(t.Context(), job), "accepted is not removed")
	job.Claim = "second"
	require.Equal(t, missing, c.remove(t.Context(), job))
	require.EqualValues(t, 1, deletes.Load())
}

func TestReplacementBetweenObservationAndDelete(t *testing.T) {
	instance, body := fixture()
	var deletes atomic.Int32
	c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "DELETE" {
			assert.Equal(t, instance.AssignmentID, r.Header.Get("X-Sandbox-Assignment"))
			deletes.Add(1)
			w.WriteHeader(http.StatusPreconditionFailed)
			return
		}
		if deletes.Load() != 0 {
			io.WriteString(w, strings.Replace(body, instance.AssignmentID, strings.Repeat("b", 64), 1))
			return
		}
		io.WriteString(w, body)
	})
	job := store.SandboxJob{Action: store.SandboxDelete, Claim: "first", Sandbox: instance}
	require.Equal(t, failed, c.remove(t.Context(), job))
	job.Claim = "second"
	require.Equal(t, missing, c.remove(t.Context(), job))
	require.EqualValues(t, 1, deletes.Load())
}

func TestExecFailsClosedAfterSubmit(t *testing.T) {
	instance, body := fixture()
	for _, tc := range []struct {
		name   string
		status int
		stream string
	}{
		{"replaced after GET", 412, ""},
		{"redirect", 307, ""},
		{"gateway lost response", 502, ""},
		{"unconfirmed start", 200, ": ready\n\n"},
		{"error event", 200, "event: error\ndata: {\"reason\":\"Timeout\"}\n\n" + exitOK},
		{"nonzero", 200, "event: exit\ndata: {\"exitCode\":1}\n\n"},
		{"missing code", 200, "event: exit\ndata: {}\n\n"},
		{"truncated exit", 200, strings.TrimSuffix(exitOK, "\n")},
		{"output is not exit", 200, "event: output\ndata: {\"exitCode\":0}\n\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var attempts atomic.Int32
			c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method == "GET" && r.URL.Path == item {
					io.WriteString(w, body)
					return
				}
				attempts.Add(1)
				assert.Equal(t, console, r.URL.Path)
				w.Header().Set("Content-Type", "text/event-stream")
				w.Header().Set("Location", "/must-not-follow")
				w.WriteHeader(tc.status)
				io.WriteString(w, tc.stream)
			})
			require.Equal(t, failed, c.exec(t.Context(), instance))
			require.EqualValues(t, 1, attempts.Load())
		})
	}
}

func TestRedirectDoesNotForwardBearer(t *testing.T) {
	instance, _ := fixture()
	c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, item, r.URL.Path)
		http.Redirect(w, r, "/must-not-follow", http.StatusFound)
	})
	require.False(t, c.Live(t.Context(), instance))
}

func TestInvalidConfigurationAndPaths(t *testing.T) {
	for _, origin := range []string{"http://localhost", "https://user:pass@example.test", "https://example.test/base", "https://example.test?q=1", "https://example.test/#test"} {
		_, err := New(origin, "pj-test", "agent", "token")
		require.Error(t, err)
		require.NotContains(t, err.Error(), origin)
	}
	for _, bad := range []string{"", "../../outside", "x%2Fy", "x?y", "UPPER"} {
		_, err := New("https://api.example.test", bad, "agent", "token")
		require.Error(t, err)
		_, err = New("https://api.example.test", "pj-test", bad, "token")
		require.Error(t, err)
	}
	instance, _ := fixture()
	c := testClient(t, func(http.ResponseWriter, *http.Request) { t.Error("unexpected network request") })
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	require.False(t, c.Live(ctx, instance))
	instance.ID = "../other"
	require.False(t, c.Live(t.Context(), instance))
	require.Equal(t, failed, c.remove(t.Context(), store.SandboxJob{Sandbox: instance}))
}
