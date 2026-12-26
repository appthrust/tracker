package api

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/appthrust/appserver-go/accesskey"
	"github.com/appthrust/appserver-go/appserver/identity"
	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/stretchr/testify/require"
)

func TestErgoPublicAPIRequiresSignedInConfirmationOfCurrentIssue(t *testing.T) {
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	signer := accesskey.NewES256Signer("test-key", private)
	jwks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(signer.JWKS())
	}))
	t.Cleanup(jwks.Close)
	issuer := accesskey.IssuerURL(jwks.URL)
	h := newHarnessTrusting(t, identity.Trust{AccessIssuer: issuer, AccessAudience: "tracker"})
	assertion := func(subject accesskey.Subject) string {
		value, err := signer.Sign(accesskey.Claims{Issuer: issuer, Audience: "tracker", Project: "pj-test", KeyName: "ak-test", Subject: subject,
			Scopes: []string{scopeRead, scopeWrite, "tracker:complete"}, JTI: "test", IssuedAt: time.Now(), ExpiresAt: time.Now().Add(time.Minute)})
		require.NoError(t, err)
		return "Bearer " + value
	}
	registered := call[domain.Agent](h, "admin", "POST", "/agents", store.AgentCreate{Handle: "astra", Name: "Astra", OwnerSub: "custodian"}, 201)
	ordinary := call[domain.Agent](h, "admin", "POST", "/agents", store.AgentCreate{Handle: "routine", Name: "Other", OwnerSub: "custodian"}, 201)
	issue := call[domain.Issue](h, "viewer", "POST", "/issues", map[string]string{"title": "Test issue", "type": "task", "description": "Synthetic input"}, 201)
	path := "/issues/" + issue.ID
	digest := ergorun.Digest(ergorun.Prompt(issue.Title, issue.Description))
	sub := "agent:" + registered.ID
	confirmation := map[string]any{"assigneeSub": sub, "ergoInputSHA256": digest, "expectedUpdatedAt": issue.UpdatedAt}
	call[any](h, "viewer", "PATCH", path, confirmation, 403)
	h.database.SandboxAgent = registered.Handle
	h.database.Ergo = &ergorun.Policy{
		ApprovalID: "test-approval", SourceProjectID: "pj-test", SourceProjectUID: "source", InstallationUID: "app",
		ExecutionProjectID: "pj-exec", ExecutionProjectUID: "exec", TemplateUID: "template", BindingUID: "binding", MemberUID: "member",
		AgentHandle: registered.Handle, AgentID: registered.ID, OwnerSub: registered.Owner.Sub, DelegatorSub: "viewer",
		ExpiresAt: time.Now().Add(time.Hour), MaxRuns: 2, MaxInputBytes: 4096, ApprovedInputs: map[string]string{issue.ID: digest},
		Model: ergorun.Model, SyntheticDataOnly: true, AllowGlobal: true, MaxCallUSDMicros: 1, BudgetUSDMicros: 2,
	}
	require.NoError(t, h.database.ReconcileSandboxPolicy(t.Context(), "pj-test"))
	agents := call[items[map[string]any]](h, "viewer", "GET", "/agents", nil, 200)
	require.Len(t, agents.Items, 2)
	require.Equal(t, true, agents.Items[0]["ergoDisclosure"])
	require.NotContains(t, agents.Items[1], "ergoDisclosure")
	call[any](h, "viewer", "POST", "/issues", map[string]string{"title": "Test issue", "type": "task", "assigneeSub": sub}, 403)
	call[any](h, "viewer", "PATCH", path, map[string]any{"assigneeSub": sub, "expectedUpdatedAt": issue.UpdatedAt}, 403)
	call[any](h, "viewer", "PATCH", path, map[string]string{"assigneeSub": sub, "ergoInputSHA256": digest}, 403)
	call[any](h, "admin", "PATCH", path, confirmation, 403)
	data, err := json.Marshal(confirmation)
	require.NoError(t, err)
	rawCall(t, h, assertion(accesskey.Subject{Kind: accesskey.SubjectUser, ID: "viewer"}), "PATCH", path, "", data, 403)
	rawCall(t, h, assertion(accesskey.Subject{Kind: accesskey.SubjectExternal, ID: registered.Handle}), "POST", path+"/comments", "", []byte(`{"body":"impersonation"}`), 403)
	rawCall(t, h, assertion(accesskey.Subject{Kind: accesskey.SubjectExternal, ID: ordinary.Handle}), "GET", "/me", "", nil, 200)
	updated := call[domain.Issue](h, "viewer", "PATCH", path, map[string]string{"priority": "high"}, 200)
	require.Nil(t, updated.Assignee)
	call[any](h, "viewer", "PATCH", path, confirmation, 409)
	confirmation["expectedUpdatedAt"] = updated.UpdatedAt
	assigned := call[domain.Issue](h, "viewer", "PATCH", path, confirmation, 200)
	require.NotNil(t, assigned.ActiveRun)
	require.Equal(t, sub, assigned.ActiveRun.Agent.Sub)
	require.Equal(t, "viewer", assigned.Delegator.Sub)
	call[domain.Issue](h, "viewer", "PATCH", path, map[string]any{"assigneeSub": nil}, 200)
	call[any](h, "viewer", "PATCH", path, confirmation, 409)
	runs := call[items[domain.Run]](h, "viewer", "GET", path+"/runs", nil, 200)
	require.Len(t, runs.Items, 1)
	require.Equal(t, "canceled", runs.Items[0].State)
}
