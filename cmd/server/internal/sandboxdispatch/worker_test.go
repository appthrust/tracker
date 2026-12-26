package sandboxdispatch

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"

	"github.com/appthrust/appserver-go/appserver/pgstore/testutil"
	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func rpcIdentity(t *testing.T, names ...string) (tls.Certificate, []byte, []byte) {
	t.Helper()
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	cert := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: names[0]}, DNSNames: names,
		NotBefore: time.Now().Add(-time.Minute), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, pub, key)
	require.NoError(t, err)
	pk, err := x509.MarshalPKCS8PrivateKey(key)
	require.NoError(t, err)
	crt := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})
	priv := pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pk})
	pair, err := tls.X509KeyPair(crt, priv)
	require.NoError(t, err)
	return pair, crt, priv
}

// Use the real worker TLS dialer, changing only DNS routing to the local
// test listener. Each self-signed leaf is its peer's only trust anchor.
func rpcWorker(t *testing.T, s *Source, client *Client) (*worker, string) {
	t.Helper()
	server, ca, _ := rpcIdentity(t, ServerName(s.pins.Project))
	identity, crt, key := rpcIdentity(t, "tracker-dispatch."+s.pins.Project+".internal")
	dir := t.TempDir()
	for name, data := range map[string][]byte{"ca.crt": ca, "client.crt": crt, "client.key": key} {
		require.NoError(t, os.WriteFile(dir+"/"+name, data, 0600))
	}
	pool := x509.NewCertPool()
	pool.AddCert(identity.Leaf)
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Empty(t, r.Header.Get("Authorization"))
		s.ServeHTTP(w, r)
	}))
	srv.TLS = &tls.Config{MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{server}, ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: pool}
	srv.StartTLS()
	t.Cleanup(srv.Close)
	worker, err := newWorker(client, s.pins, dir)
	require.NoError(t, err)
	worker.origin = srv.URL
	return worker, dir
}

func TestDispatcherFreshLiveReadAndMutualTrust(t *testing.T) {
	s := NewSource(&store.Store{Ergo: approvedPolicy()})
	target, body := fixture()
	var reads atomic.Int32
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodGet, r.Method)
		assert.Equal(t, item, r.URL.Path)
		assert.Equal(t, "Bearer first", r.Header.Get("Authorization"))
		if reads.Add(1) == 1 {
			io.WriteString(w, body)
		} else {
			w.WriteHeader(http.StatusForbidden)
		}
	})
	worker, dir := rpcWorker(t, s, client)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	for _, live := range []bool{true, false} {
		caller := store.SandboxCaller{AssignmentID: target.AssignmentID, PodUID: "pod", RequestID: rand.Text()}
		result := make(chan bool, 1)
		go func() { result <- s.Live(ctx, target, caller) }()
		require.True(t, worker.checkOne(ctx))
		require.Equal(t, live, <-result)
	}
	require.EqualValues(t, 2, reads.Load())
	wrong := s.pins
	for _, field := range []*string{&wrong.Approval, &wrong.ProjectUID, &wrong.SourceUID, &wrong.MemberUID, &wrong.BindingUID, &wrong.TemplateUID, &wrong.Installation} {
		wrong = s.pins
		*field = "replaced"
		require.Equal(t, http.StatusForbidden, worker.call(ctx, claimPath, wrong, nil))
		require.Equal(t, http.StatusForbidden, worker.call(ctx, pollPath, wrong, nil))
	}
	_, mixed, key := rpcIdentity(t, "tracker-dispatch.pj-test.internal", "tracker-gateway.pj-test.internal")
	require.NoError(t, os.WriteFile(dir+"/client.crt", mixed, 0600))
	require.NoError(t, os.WriteFile(dir+"/client.key", key, 0600))
	require.Zero(t, worker.call(ctx, claimPath, wrong, nil), "a rotated mixed-role identity must not be presented")
}

func TestDelegatedLeaseAssignmentRevocationAndCleanup(t *testing.T) {
	db, _ := testutil.Database(t, store.Open)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	p := approvedPolicy()
	require.NoError(t, db.EnsureWorkspace(ctx, p.SourceProjectID))
	person := domain.Actor{Person: domain.Person{Sub: p.OwnerSub, Name: "Pat"}, Kind: "person", Role: "Admin"}
	var assignee domain.Person
	var issue domain.Issue
	require.NoError(t, db.InWorkspace(ctx, p.SourceProjectID, true, func(tx *store.Tx) error {
		agent, err := tx.CreateAgent(store.AgentCreate{Handle: p.AgentHandle, Name: "Astra", OwnerSub: p.OwnerSub}, person.Person, person)
		if err != nil {
			return err
		}
		p.AgentID = agent.ID
		assignee = agent.Person()
		issue, err = tx.CreateIssue(store.IssueCreate{Title: "Synthetic", Description: "Synthetic details", Type: "task"}, person.Person, nil)
		return err
	}))
	digest := ergorun.Digest(ergorun.Prompt(issue.Title, issue.Description))
	p.ApprovedInputs = map[string]string{issue.ID: digest}
	var drain atomic.Bool
	db.SandboxAgent, db.Ergo, db.ErgoDraining = p.AgentHandle, p, drain.Load
	require.NoError(t, db.ReconcileSandboxPolicy(ctx, p.SourceProjectID))
	require.NoError(t, db.InWorkspace(ctx, p.SourceProjectID, true, func(tx *store.Tx) error {
		_, err := tx.PatchIssue(issue.ID, store.IssuePatch{
			ExpectedUpdatedAt: &issue.UpdatedAt,
			AssigneeSub:       store.Field[string]{Present: true, Value: &assignee.Sub},
			ErgoInputSHA256:   store.Field[string]{Present: true, Value: &digest},
		}, person, &assignee)
		return err
	}))
	target, body := fixture()
	var deleted, executed atomic.Int32
	client := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "POST " + collection:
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
			assert.Equal(t, target.AssignmentID, r.Header.Get("X-Sandbox-Assignment"))
			caller := store.SandboxCaller{AssignmentID: target.AssignmentID, PodUID: "pod", RequestID: rand.Text()}
			assert.NoError(t, db.InWorkspace(ctx, p.SourceProjectID, true, func(tx *store.Tx) error {
				_, err := tx.SandboxOperation(caller, "assignment", store.SandboxInput{})
				return err
			}))
			drain.Store(true)
			assert.NoError(t, db.ReconcileSandboxPolicy(ctx, p.SourceProjectID))
			caller.RequestID = rand.Text()
			assert.Error(t, db.InWorkspace(ctx, p.SourceProjectID, true, func(tx *store.Tx) error {
				_, err := tx.SandboxOperation(caller, "assignment", store.SandboxInput{})
				return err
			}))
			w.Header().Set("Content-Type", "text/event-stream")
			io.WriteString(w, exitOK)
		case "DELETE " + item:
			assert.Equal(t, target.AssignmentID, r.Header.Get("X-Sandbox-Assignment"))
			deleted.Add(1)
			w.WriteHeader(http.StatusAccepted)
		default:
			t.Errorf("unexpected Platform operation %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	})
	s := NewSource(db)
	worker, _ := rpcWorker(t, s, client)
	var create lease
	require.Equal(t, http.StatusOK, worker.call(ctx, claimPath, s.pins, &create))
	require.True(t, create.valid(s.pins, time.Now()))
	instance, result := client.perform(ctx, create.Job)
	report := completion{Lease: create, Instance: instance, Result: result}
	require.Equal(t, http.StatusNoContent, worker.call(ctx, completePath, report, nil))
	require.Equal(t, http.StatusConflict, worker.call(ctx, completePath, report, nil), "a used claim must be stale")
	require.True(t, worker.runOne(ctx), "exec")
	require.True(t, worker.runOne(ctx), "drain permits deletion")
	require.Equal(t, http.StatusNoContent, worker.call(ctx, claimPath, s.pins, new(lease)))
	require.EqualValues(t, 1, executed.Load())
	require.EqualValues(t, 1, deleted.Load())
}
