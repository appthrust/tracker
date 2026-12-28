package api

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/appthrust/appserver-go/accesskey"
	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/appserver-go/appserver/identity"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/stretchr/testify/require"
)

func documentProjectPath(h *harness, name string) string {
	h.t.Helper()
	project := call[domain.Project](h, "writer", "POST", "/projects", map[string]string{"name": name}, 201)
	return "/projects/" + project.ID
}

func TestProjectDocumentLifecycle(t *testing.T) {
	h := newHarness(t)
	now := time.Date(2026, 12, 28, 15, 0, 0, 123456789, time.FixedZone("JST", 9*60*60))
	h.database.Now = func() time.Time { return now }
	project := documentProjectPath(h, "Release")
	list := project + "/documents"
	call[any](h, "", "GET", list, nil, 401)
	call[any](h, "", "POST", list, nil, 401)
	require.JSONEq(t, `{"items":[]}`, string(rawCall(t, h, "Bearer "+token("reader"), "GET", list, "", nil, 200)))

	bearer := "Bearer " + token("author")
	input := []byte(`{"title":"　Launch  ","kind":"design","body":"  # Scope\n\nShip.\n"}`)
	response := rawCall(t, h, bearer, "POST", list, "launch", input, 201)
	require.Equal(t, response, rawCall(t, h, bearer, "POST", list, "launch", input, 201))
	rawCall(t, h, bearer, "POST", list, "launch", []byte(`{"title":"Different","kind":"note","body":"X"}`), 409)
	var first domain.ProjectDocument
	require.NoError(t, json.Unmarshal(response, &first))
	require.True(t, domain.ValidID(first.ID))
	require.Equal(t, project, "/projects/"+first.ProjectID)
	require.Equal(t, "Launch", first.Title)
	require.Equal(t, "  # Scope\n\nShip.\n", first.Body)
	require.Equal(t, "design", first.Kind)
	require.EqualValues(t, 1, first.Revision)
	require.False(t, first.Archived)
	require.Equal(t, domain.Person{Sub: "author", Name: "author"}, first.Author)
	require.Equal(t, first.Author, first.Editor)
	require.Equal(t, now.UTC().Truncate(time.Microsecond), first.CreatedAt)
	require.Equal(t, first.CreatedAt, first.UpdatedAt)
	path := list + "/" + first.ID
	history := path + "/revisions"
	call[any](h, "", "GET", path, nil, 401)
	call[any](h, "", "PATCH", path, nil, 401)
	call[any](h, "", "GET", history, nil, 401)
	call[any](h, "", "GET", history+"/1", nil, 401)

	now = now.Add(time.Minute)
	unchanged := call[domain.ProjectDocument](h, "other", "PATCH", path, map[string]any{"expectedRevision": 1, "title": " Launch ", "archived": false}, 200)
	require.Equal(t, first, unchanged)
	edit := map[string]any{"expectedRevision": 1, "kind": "decision", "body": "**Approved**"}
	second := call[domain.ProjectDocument](h, "editor", "PATCH", path, edit, 200)
	require.EqualValues(t, 2, second.Revision)
	require.Equal(t, first.Author, second.Author)
	require.Equal(t, first.CreatedAt, second.CreatedAt)
	require.Equal(t, domain.Person{Sub: "editor", Name: "editor"}, second.Editor)
	require.Equal(t, now.UTC().Truncate(time.Microsecond), second.UpdatedAt)
	require.Equal(t, "decision", second.Kind)
	require.Equal(t, "**Approved**", second.Body)
	// Even replaying identical changes needs the current base revision.
	require.Equal(t, "conflict", call[httpx.Error](h, "other", "PATCH", path, edit, 409).Code)
	require.Equal(t, second, call[domain.ProjectDocument](h, "reader", "GET", path, nil, 200))
	archived := call[domain.ProjectDocument](h, "editor", "PATCH", path, map[string]any{"expectedRevision": 2, "archived": true}, 200)
	require.True(t, archived.Archived)
	require.EqualValues(t, 3, archived.Revision)
	for _, rejected := range []map[string]any{
		{"expectedRevision": 3, "title": "New"}, {"expectedRevision": 3, "archived": true},
		{"expectedRevision": 3, "archived": false, "body": second.Body},
	} {
		call[any](h, "admin", "PATCH", path, rejected, 409)
	}
	require.Equal(t, []domain.ProjectDocumentSummary{archived.ProjectDocumentSummary}, call[items[domain.ProjectDocumentSummary]](h, "reader", "GET", list, nil, 200).Items)
	require.EqualValues(t, 1, call[domain.Project](h, "reader", "GET", project, nil, 200).DocumentCount)
	call[any](h, "admin", "DELETE", path, nil, 404)
	call[any](h, "admin", "DELETE", project, nil, 409)
	call[any](h, "admin", "PATCH", project, map[string]bool{"archived": true}, 200)
	rawCall(t, h, bearer, "POST", list, "", input, 409)
	restore := map[string]any{"expectedRevision": 3, "archived": false}
	call[any](h, "admin", "PATCH", path, restore, 409)
	require.Equal(t, archived, call[domain.ProjectDocument](h, "reader", "GET", path, nil, 200))
	require.Equal(t, first, call[domain.ProjectDocument](h, "reader", "GET", history+"/1", nil, 200))
	call[any](h, "admin", "PATCH", project, map[string]bool{"archived": false}, 200)
	restored := call[domain.ProjectDocument](h, "other", "PATCH", path, restore, 200)
	require.False(t, restored.Archived)
	require.EqualValues(t, 4, restored.Revision)
	require.Equal(t, second.Body, restored.Body)
	reverted := call[domain.ProjectDocument](h, "author", "PATCH", path, map[string]any{
		"expectedRevision": 4, "title": first.Title, "kind": first.Kind, "body": first.Body,
	}, 200)
	require.EqualValues(t, 5, reverted.Revision)
	require.Equal(t, first.Body, reverted.Body)
	call[any](h, "admin", "PATCH", history+"/1", edit, 404)
	call[any](h, "admin", "DELETE", history+"/1", nil, 404)
	for _, snapshot := range []domain.ProjectDocument{first, second, archived, restored, reverted} {
		got := call[domain.ProjectDocument](h, "reader", "GET", history+"/"+strconv.FormatInt(snapshot.Revision, 10), nil, 200)
		require.Equal(t, snapshot, got)
	}
}

func TestProjectDocumentValidation(t *testing.T) {
	h := newHarness(t)
	list := documentProjectPath(h, "Validation") + "/documents"
	title := strings.Repeat("文", 160)
	body := strings.Repeat("あ", 21845) + "\n"
	first := call[domain.ProjectDocument](h, "writer", "POST", list, store.ProjectDocumentCreate{Title: " " + title + " ", Kind: "note", Body: body}, 201)
	require.Equal(t, title, first.Title)
	require.Equal(t, body, first.Body)
	path := list + "/" + first.ID
	for _, fields := range []map[string]any{
		{"title": "　"}, {"title": title + "!"}, {"title": "a\x00b"}, {"title": nil}, {"title": 8},
		{"kind": "report"}, {"kind": nil}, {"kind": false}, {"body": nil}, {"body": "\n　\t"}, {"body": "a\x00b"}, {"body": body + "!"},
		{"author": map[string]string{"sub": "admin"}}, {"editor": "admin"}, {"projectId": first.ProjectID}, {"revision": 9}, {"updatedAt": "now"},
	} {
		create := map[string]any{"title": "Launch", "kind": "design", "body": "# Design"}
		maps.Copy(create, fields)
		call[any](h, "writer", "POST", list, create, 400)
		fields["expectedRevision"] = 1
		call[any](h, "writer", "PATCH", path, fields, 400)
	}
	for _, fields := range []map[string]any{
		{"kind": "design", "body": "Body"}, {"title": "Title", "body": "Body"}, {"title": "Title", "kind": "design"},
		{"title": "Title", "kind": "note", "body": "Body", "archived": false},
	} {
		call[any](h, "writer", "POST", list, fields, 400)
	}
	for _, fields := range []map[string]any{
		{}, {"title": "Edit"}, {"expectedRevision": 1}, {"expectedRevision": 1, "archived": nil}, {"expectedRevision": 1, "archived": "true"},
	} {
		call[any](h, "writer", "PATCH", path, fields, 400)
	}
	for _, bad := range []any{nil, 0, -1, 1.5, "1", true, int64(1 << 53)} {
		call[any](h, "writer", "PATCH", path, map[string]any{"expectedRevision": bad, "body": "Changed"}, 400)
	}
	bearer := "Bearer " + token("writer")
	for _, malformed := range []string{"\xff", `\ud800`, `\udc00`, `\ud800\u0061`} {
		rawCall(t, h, bearer, "POST", list, "", []byte(`{"title":"`+malformed+`","kind":"design","body":"Test"}`), 400)
		rawCall(t, h, bearer, "PATCH", path, "", []byte(`{"expectedRevision":1,"body":"`+malformed+`"}`), 400)
	}
	history := path + "/revisions"
	for _, value := range []string{"0", "01", "%2B1", "-1", "1.1", "1e2", "x", "9007199254740992", "9223372036854775808"} {
		call[any](h, "reader", "GET", history+"/"+value, nil, 400)
		call[any](h, "reader", "GET", history+"?before="+value, nil, 400)
	}
	call[any](h, "reader", "GET", history+"?before=", nil, 400)
	call[any](h, "reader", "GET", history+"?before=2&before=3", nil, 400)
	call[any](h, "reader", "GET", history+"/2", nil, 404)
	require.Equal(t, first, call[domain.ProjectDocument](h, "reader", "GET", path, nil, 200))
	var valid domain.ProjectDocument
	require.NoError(t, json.Unmarshal(rawCall(t, h, bearer, "PATCH", path, "", []byte(`{"expectedRevision":1,"body":"\ud840\udc00\\ud800\ufffd"}`), 200), &valid))
	require.Equal(t, "\U00020000\\ud800\ufffd", valid.Body)
}

func TestProjectDocumentIsolation(t *testing.T) {
	h := newHarness(t)
	list := documentProjectPath(h, "Local") + "/documents"
	other := documentProjectPath(h, "Other") + "/documents"
	input := store.ProjectDocumentCreate{Title: "A decision", Kind: "decision", Body: "Here"}
	local := call[domain.ProjectDocument](h, "writer", "POST", list, input, 201)
	var foreign domain.ProjectDocument
	require.NoError(t, h.database.EnsureWorkspace(t.Context(), "pj-other"))
	require.NoError(t, h.database.InWorkspace(t.Context(), "pj-other", true, func(tx *store.Tx) error {
		actor := domain.Actor{Person: domain.Person{Sub: "writer", Name: "Writer"}}
		project, err := tx.CreateProject(store.ProjectCreate{Name: "Local"}, actor)
		if err != nil {
			return err
		}
		foreign, err = tx.CreateProjectDocument(project.ID, input, actor)
		return err
	}))
	foreignList := "/projects/" + foreign.ProjectID + "/documents"
	call[any](h, "admin", "GET", foreignList, nil, 404)
	call[any](h, "admin", "POST", foreignList, input, 404)
	for _, path := range []string{other + "/" + local.ID, list + "/" + foreign.ID, foreignList + "/" + foreign.ID, list + "/unknown"} {
		call[any](h, "admin", "GET", path, nil, 404)
		call[any](h, "admin", "GET", path+"/revisions", nil, 404)
		call[any](h, "admin", "GET", path+"/revisions?before=1", nil, 404)
		call[any](h, "admin", "GET", path+"/revisions/1", nil, 404)
		call[any](h, "admin", "PATCH", path, map[string]any{"expectedRevision": 1, "body": "Unauthorized"}, 404)
	}
	require.Equal(t, local, call[domain.ProjectDocument](h, "reader", "GET", list+"/"+local.ID, nil, 200))
	require.Equal(t, []domain.ProjectDocumentSummary{local.ProjectDocumentSummary}, call[items[domain.ProjectDocumentSummary]](h, "reader", "GET", list, nil, 200).Items)
	require.Empty(t, call[items[domain.ProjectDocumentSummary]](h, "reader", "GET", other, nil, 200).Items)
}

func TestProjectDocumentPaginationAndOrder(t *testing.T) {
	h := newHarness(t)
	now := time.Date(2026, 12, 28, 3, 0, 0, 0, time.UTC)
	h.database.Now = func() time.Time { return now }
	list := documentProjectPath(h, "Planning") + "/documents"
	input := store.ProjectDocumentCreate{Title: "Specification", Kind: "design", Body: "# A large design"}
	first := call[domain.ProjectDocument](h, "writer", "POST", list, input, 201)
	second := call[domain.ProjectDocument](h, "writer", "POST", list, input, 201)
	if first.ID < second.ID {
		first, second = second, first
	}
	// Exact JSON comparison also rules out leaked bodies on both list routes.
	checkPage := func(path string, expected any) {
		t.Helper()
		want, err := json.Marshal(expected)
		require.NoError(t, err)
		got := rawCall(t, h, "Bearer "+token("reader"), "GET", path, "", nil, 200)
		require.JSONEq(t, string(want), string(got))
	}
	checkPage(list, items[domain.ProjectDocumentSummary]{[]domain.ProjectDocumentSummary{first.ProjectDocumentSummary, second.ProjectDocumentSummary}})
	path := list + "/" + second.ID
	history := path + "/revisions"
	snapshots := []domain.ProjectDocumentSummary{second.ProjectDocumentSummary}
	now = now.Add(time.Hour)
	for revision := 1; revision <= 20; revision++ {
		edited := call[domain.ProjectDocument](h, "editor", "PATCH", path, map[string]any{
			"expectedRevision": revision, "title": "Draft " + strconv.Itoa(revision),
		}, 200)
		snapshots = append(snapshots, edited.ProjectDocumentSummary)
	}
	slices.Reverse(snapshots)
	checkPage(list, items[domain.ProjectDocumentSummary]{[]domain.ProjectDocumentSummary{snapshots[0], first.ProjectDocumentSummary}})
	checkPage(history, store.DocumentRevisionPage{Items: snapshots[:20], NextBefore: new(int64(2))})
	// An edit after reading the first page cannot move entries across its cursor.
	call[any](h, "editor", "PATCH", path, map[string]any{"expectedRevision": 21, "archived": true}, 200)
	checkPage(history+"?before=2", store.DocumentRevisionPage{Items: snapshots[20:]})
	checkPage(history+"?before=21", store.DocumentRevisionPage{Items: snapshots[1:]})
	checkPage(history+"?before=1", store.DocumentRevisionPage{Items: []domain.ProjectDocumentSummary{}})
}

func TestProjectDocumentConcurrentEdits(t *testing.T) {
	h := newHarness(t)
	list := documentProjectPath(h, "Concurrency") + "/documents"
	first := call[domain.ProjectDocument](h, "writer", "POST", list, store.ProjectDocumentCreate{Title: "Draft", Kind: "note", Body: "Start"}, 201)
	path := list + "/" + first.ID
	start := make(chan struct{})
	var workers sync.WaitGroup
	responses := map[string]*httptest.ResponseRecorder{}
	for _, author := range []string{"alex", "sam"} {
		r := httptest.NewRequestWithContext(t.Context(), "PATCH", "/api/tracker/v1"+path, strings.NewReader(`{"expectedRevision":1,"body":"`+author+`"}`))
		r.Header.Set("Authorization", "Bearer "+token(author))
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		responses[author] = w
		workers.Go(func() {
			<-start
			h.server.Config.Handler.ServeHTTP(w, r)
		})
	}
	close(start)
	workers.Wait()
	require.ElementsMatch(t, []int{200, 409}, []int{responses["alex"].Code, responses["sam"].Code})
	var winner domain.ProjectDocument
	for author, w := range responses {
		if w.Code == 200 {
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &winner))
			require.Equal(t, author, winner.Body)
			require.Equal(t, author, winner.Editor.Sub)
		} else {
			var conflict httpx.Error
			require.NoError(t, json.Unmarshal(w.Body.Bytes(), &conflict))
			require.Equal(t, "conflict", conflict.Code)
		}
	}
	require.EqualValues(t, 2, winner.Revision)
	require.Equal(t, winner, call[domain.ProjectDocument](h, "reader", "GET", path, nil, 200))
	page := call[store.DocumentRevisionPage](h, "reader", "GET", path+"/revisions", nil, 200)
	require.Equal(t, []domain.ProjectDocumentSummary{winner.ProjectDocumentSummary, first.ProjectDocumentSummary}, page.Items)
}

func TestProjectDocumentAgentAttribution(t *testing.T) {
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	signer := accesskey.NewES256Signer("document-test", private)
	jwks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _ = json.NewEncoder(w).Encode(signer.JWKS()) }))
	t.Cleanup(jwks.Close)
	issuer := accesskey.IssuerURL(jwks.URL)
	h := newHarnessTrusting(t, identity.Trust{AccessIssuer: issuer, AccessAudience: "tracker"})
	agent := call[domain.Agent](h, "admin", "POST", "/agents", store.AgentCreate{Handle: "astra", Name: "Astra", OwnerSub: "alex"}, 201)
	assertion := func(scope string) string {
		value, err := signer.Sign(accesskey.Claims{
			Issuer: issuer, Audience: "tracker", Project: "pj-test", KeyName: "ak-agent", Subject: accesskey.Subject{Kind: accesskey.SubjectExternal, ID: agent.Handle},
			Scopes: []string{scope}, JTI: "test", IssuedAt: time.Now(), ExpiresAt: time.Now().Add(time.Minute),
		})
		require.NoError(t, err)
		return "Bearer " + value
	}
	read, write := assertion(scopeRead), assertion(scopeWrite)
	list := documentProjectPath(h, "Agent") + "/documents"
	data := []byte(`{"title":"Record","kind":"decision","body":"Proposed"}`)
	rawCall(t, h, read, "POST", list, "", data, 403)
	created := rawCall(t, h, write, "POST", list, "", data, 201)
	require.Contains(t, string(created), `"kind":"agent"`)
	var first domain.ProjectDocument
	require.NoError(t, json.Unmarshal(created, &first))
	require.Equal(t, agent.Person(), first.Author)
	require.Equal(t, first.Author, first.Editor)
	path := list + "/" + first.ID
	rawCall(t, h, write, "GET", path, "", nil, 403)
	patch := []byte(`{"expectedRevision":1,"body":"Reviewed"}`)
	rawCall(t, h, read, "PATCH", path, "", patch, 403)
	renamed := call[domain.Agent](h, "admin", "PATCH", "/agents/"+agent.ID, map[string]string{"name": "New name", "ownerSub": "sam"}, 200)
	var second domain.ProjectDocument
	require.NoError(t, json.Unmarshal(rawCall(t, h, write, "PATCH", path, "", patch, 200), &second))
	require.Equal(t, first.Author, second.Author)
	require.Equal(t, renamed.Person(), second.Editor)
	var original domain.ProjectDocument
	require.NoError(t, json.Unmarshal(rawCall(t, h, read, "GET", path+"/revisions/1", "", nil, 200), &original))
	require.Equal(t, first, original)
	call[any](h, "admin", "PATCH", "/agents/"+agent.ID, map[string]bool{"disabled": true}, 200)
	rawCall(t, h, read, "GET", path, "", nil, 403)
	require.Equal(t, second, call[domain.ProjectDocument](h, "reader", "GET", path, nil, 200))
	require.Equal(t, []domain.ProjectDocumentSummary{second.ProjectDocumentSummary}, call[items[domain.ProjectDocumentSummary]](h, "reader", "GET", list, nil, 200).Items)
	page := call[store.DocumentRevisionPage](h, "reader", "GET", path+"/revisions", nil, 200)
	require.Equal(t, []domain.ProjectDocumentSummary{second.ProjectDocumentSummary, first.ProjectDocumentSummary}, page.Items)
}
