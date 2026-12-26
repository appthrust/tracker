package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/sandboxdispatch"
	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/oklog/ulid/v2"
	"github.com/stretchr/testify/require"
)

func installSource(t *testing.T) (*ergorun.Policy, string) {
	t.Helper()
	p := &ergorun.Policy{
		SourceProjectID: "pj-source", SourceProjectUID: "source", InstallationUID: "installation", ApprovalID: "approval",
		ExecutionProjectID: "pj-test", ExecutionProjectUID: "execution", BindingUID: "binding", MemberUID: "member", TemplateUID: "template",
		AgentID: ulid.Make().String(), AgentHandle: "astra", OwnerSub: "pat", DelegatorSub: "pat", ExpiresAt: time.Now().UTC().Add(time.Hour),
		Model: ergorun.Model, MaxRuns: 1, MaxInputBytes: 4096, SyntheticDataOnly: true, AllowGlobal: true,
		BudgetUSDMicros: 100, MaxCallUSDMicros: 100, ApprovedInputs: map[string]string{ulid.Make().String(): ergorun.Digest("synthetic")},
	}
	path := filepath.Join(t.TempDir(), "policy.json")
	data, err := json.Marshal(p)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(path, data, 0600))
	t.Setenv("TRACKER_SANDBOX_TOKEN_FILE", "")
	t.Setenv("TRACKER_SANDBOX_AGENT", p.AgentHandle)
	t.Setenv("TRACKER_ERGO_POLICY_FILE", path)
	t.Setenv("TRACKER_ERGO_APPROVAL_ID", p.ApprovalID)
	t.Setenv("TRACKER_ERGO_INSTALLATION_UID", p.InstallationUID)
	t.Setenv("TRACKER_ERGO_SOURCE_UID", p.SourceProjectUID)
	return p, path
}

func TestSourcePinsAndProjectedWithdrawal(t *testing.T) {
	p, path := installSource(t)
	for _, key := range []string{"TRACKER_ERGO_APPROVAL_ID", "TRACKER_ERGO_INSTALLATION_UID", "TRACKER_ERGO_SOURCE_UID", "TRACKER_SANDBOX_TOKEN_FILE", "TRACKER_ERGO_POLICY_FILE"} {
		t.Run(key, func(t *testing.T) {
			t.Setenv(key, "mismatched")
			_, err := sourcePolicy(p.SourceProjectID, p.AgentHandle)
			require.Error(t, err)
		})
	}
	_, err := sourcePolicy(p.ExecutionProjectID, p.AgentHandle)
	require.Error(t, err)
	gate, err := sourcePolicy(p.SourceProjectID, p.AgentHandle)
	require.NoError(t, err)
	project := func() {
		data, err := json.Marshal(p)
		require.NoError(t, err)
		require.NoError(t, os.WriteFile(path+".new", data, 0600))
		require.NoError(t, os.Rename(path+".new", path))
	}
	project()
	require.False(t, gate.draining())
	p.Drain = true
	project()
	require.True(t, gate.draining())
	p.Drain = false
	project()
	require.True(t, gate.draining(), "the old approval cannot be reopened")
}

func TestDelegatedPrivateVerbRoles(t *testing.T) {
	p, path := installSource(t)
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	require.NoError(t, err)
	cert := &x509.Certificate{SerialNumber: big.NewInt(1), DNSNames: []string{sandboxdispatch.ServerName(p.ExecutionProjectID)},
		NotBefore: time.Now().Add(-time.Minute), NotAfter: p.ExpiresAt}
	der, err := x509.CreateCertificate(rand.Reader, cert, cert, pub, key)
	require.NoError(t, err)
	pk, err := x509.MarshalPKCS8PrivateKey(key)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(path+".crt", pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}), 0600))
	require.NoError(t, os.WriteFile(path+".key", pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: pk}), 0600))
	t.Setenv("TRACKER_SANDBOX_TLS_KEY", path+".key")
	t.Setenv("TRACKER_SANDBOX_TLS_CERT", path+".crt")
	t.Setenv("TRACKER_SANDBOX_CLIENT_CA", path+".crt")
	cfg, err := sandboxFromEnv("", p.SourceProjectID)
	require.NoError(t, err)
	require.Nil(t, cfg.client)
	db := &store.Store{Ergo: cfg.gate.policy, ErgoDraining: cfg.gate.draining}
	h := &sandboxHandler{project: cfg.project, db: db, remote: sandboxdispatch.NewSource(db)}
	const gateway, inference, dispatcher = "tracker-gateway.pj-test.internal", "tracker-inference.pj-test.internal", "tracker-dispatch.pj-test.internal"
	state := func(names ...string) *tls.ConnectionState {
		chain := []*x509.Certificate{{DNSNames: names}}
		return &tls.ConnectionState{VerifiedChains: [][]*x509.Certificate{chain}, PeerCertificates: chain}
	}
	for _, peer := range []*tls.ConnectionState{state(gateway, dispatcher), state(inference, gateway), state("tracker-gateway.pj-source.internal"), state("*.pj-test.internal")} {
		require.Error(t, cfg.tlsConfig.VerifyConnection(*peer))
	}
	for _, tc := range []struct{ role, verb string }{
		{gateway, "admit-inference"}, {dispatcher, "admit-inference"}, {inference, "authorize"}, {dispatcher, "authorize"},
		{gateway, "dispatch/claim"}, {inference, "dispatch/reply"},
	} {
		r := httptest.NewRequest("POST", "/v1/"+tc.verb, nil)
		r.TLS = state(tc.role)
		require.NoError(t, cfg.tlsConfig.VerifyConnection(*r.TLS))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("X-Tracker-Project", p.ExecutionProjectID)
		r.Header.Set("X-Tracker-Assignment", strings.Repeat("a", 64))
		r.Header.Set("X-Tracker-Pod", "pod")
		r.Header.Set("X-Tracker-Request", rand.Text())
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		require.Equal(t, http.StatusForbidden, w.Code, tc.verb)
	}
	// Removing the trust projection must not leave a cached config usable.
	require.NoError(t, os.Remove(path+".crt"))
	_, err = cfg.tlsConfig.GetConfigForClient(nil)
	require.Error(t, err)
}

func TestAdmissionClosedSchema(t *testing.T) {
	const raw = `{"approvalID":"approval","memberUID":"member","bindingUID":"binding","templateUID":"template","inputBytes":12,"model":"global.amazon.ergo-1.0","inputSHA256":"digest"}`
	parse := func(data string) (ergorun.Admission, bool) {
		r := httptest.NewRequest("POST", "/v1/admit-inference", strings.NewReader(data))
		var a ergorun.Admission
		_, _, ok := delegatedRequest(httptest.NewRecorder(), r, &a)
		return a, ok
	}
	a, ok := parse(raw)
	require.True(t, ok)
	require.Equal(t, ergorun.Model, a.Model)
	for _, data := range []string{
		raw + `{}`, raw + strings.Repeat(" ", 4096), `{"workspace":"pj-other",` + raw[1:], `{"approvalID":"other",` + raw[1:],
		strings.Replace(raw, "bindingUID", "bindingUid", 1), strings.Replace(raw, `"inputBytes":12,`, "", 1), strings.Replace(raw, "12", "null", 1),
	} {
		_, ok := parse(data)
		require.False(t, ok)
	}
}
