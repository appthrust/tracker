package main

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestSandboxRequestRejectsTargetSelection(t *testing.T) {
	for _, tc := range []struct{ method, uri, body string }{
		{"GET", "/v1/assignment?issue=other", ""},
		{"GET", "/v1/assignment/other", ""},
		{"POST", "/v1/comments", `{"issueId":"other","body":"text"}`},
		{"POST", "/v1/requests", `{"runId":"other","kind":"question"}`},
		{"POST", "/v1/finish", `{"outcome":"succeeded","approve":true}`},
		{"POST", "/v1/finish", `{"outcome":"succeeded"}{}`},
		{"POST", "/v1/requests/123/answer", `{"option":"approve"}`},
		{"PATCH", "/v1/assignment", `{}`},
	} {
		r := httptest.NewRequest(tc.method, tc.uri, strings.NewReader(tc.body))
		_, _, ok := sandboxRequest(httptest.NewRecorder(), r)
		require.False(t, ok, tc.uri)
	}
	op, input, ok := sandboxRequest(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/v1/comments", strings.NewReader(`{"body":"investigating"}`)))
	require.True(t, ok)
	require.Equal(t, "comments", op)
	require.Equal(t, "investigating", input.Body)
}

func TestSandboxGatewayTrustIsProjectSpecific(t *testing.T) {
	t.Setenv("TRACKER_SANDBOX_AGENT", "")
	cfg, err := sandboxFromEnv("https://api.test", "pj-test")
	require.NoError(t, err)
	require.Nil(t, cfg)
	t.Setenv("TRACKER_SANDBOX_AGENT", "astra")
	t.Setenv("TRACKER_SANDBOX_TEMPLATE", "cold")
	t.Setenv("TRACKER_SANDBOX_TOKEN_FILE", "/run/dispatcher/token")
	t.Setenv("TRACKER_SANDBOX_TLS_KEY", "")
	_, err = sandboxFromEnv("https://api.test", "pj-test")
	require.Error(t, err)
	server := httptest.NewTLSServer(http.NotFoundHandler())
	defer server.Close()
	cert := server.TLS.Certificates[0]
	key, err := x509.MarshalPKCS8PrivateKey(cert.PrivateKey)
	require.NoError(t, err)
	dir := t.TempDir()
	for name, block := range map[string]pem.Block{
		"TLS_KEY":   {Type: "PRIVATE KEY", Bytes: key},
		"TLS_CERT":  {Type: "CERTIFICATE", Bytes: cert.Certificate[0]},
		"CLIENT_CA": {Type: "CERTIFICATE", Bytes: cert.Certificate[0]},
	} {
		path := filepath.Join(dir, name)
		require.NoError(t, os.WriteFile(path, pem.EncodeToMemory(&block), 0600))
		t.Setenv("TRACKER_SANDBOX_"+name, path)
	}
	cfg, err = sandboxFromEnv("https://api.test", "pj-test")
	require.NoError(t, err)
	require.Equal(t, tls.RequireAndVerifyClientCert, cfg.tlsConfig.ClientAuth)
	leaf := &x509.Certificate{DNSNames: []string{"tracker-gateway.pj-test.internal"}}
	state := tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}}
	require.Error(t, cfg.tlsConfig.VerifyConnection(state))
	state.VerifiedChains = [][]*x509.Certificate{{leaf}}
	require.NoError(t, cfg.tlsConfig.VerifyConnection(state))
	leaf.EmailAddresses = []string{"tracker@example.test"}
	require.NoError(t, cfg.tlsConfig.VerifyConnection(state))
	for _, name := range []string{"tracker-gateway.pj-other.internal", "*.pj-test.internal"} {
		leaf.DNSNames = []string{name}
		require.Error(t, cfg.tlsConfig.VerifyConnection(state))
	}
}
