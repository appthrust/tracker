package api

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/appthrust/appserver-go/accesskey"
	"github.com/appthrust/appserver-go/appserver/identity"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/stretchr/testify/require"
)

func TestTeamMembershipAndManagement(t *testing.T) {
	h := newHarness(t)
	call[any](h, "", "GET", "/teams", nil, 401)
	require.Equal(t, []domain.Team{}, call[items[domain.Team]](h, "owner", "GET", "/teams", nil, 200).Items)
	// Names come from signed-in actors, not the body or the roster reader.
	session := func(sub, name string) string {
		claims, err := json.Marshal(map[string]string{"sub": sub, "name": name, "email": sub + "@example.test"})
		require.NoError(t, err)
		return "Bearer " + base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none"}`)) + "." + base64.RawURLEncoding.EncodeToString(claims) + "."
	}
	body := rawCall(t, h, session("owner", "Zoe"), "POST", "/teams", "", []byte(`{"name":"  Support  ","description":"Shared work"}`), 201)
	var team domain.Team
	require.NoError(t, json.Unmarshal(body, &team))
	require.True(t, domain.ValidID(team.ID))
	require.Equal(t, domain.Team{ID: team.ID, Name: "Support", Description: "Shared work", CreatorSub: "owner", Joined: true, MemberCount: 1}, team)
	path := "/teams/" + team.ID
	join := func(sub string, joined bool, status int) domain.Team {
		t.Helper()
		return call[domain.Team](h, sub, "PUT", path+"/membership", map[string]bool{"joined": joined}, status)
	}
	members := func() []domain.Person {
		t.Helper()
		return call[items[domain.Person]](h, "observer", "GET", path+"/members", nil, 200).Items
	}
	require.Equal(t, []domain.Person{{Sub: "owner", Name: "Zoe"}}, members())
	call[any](h, "other", "POST", "/teams", map[string]string{"name": " Support"}, 409)
	for _, sub := range []string{"bob", "alice"} {
		rawCall(t, h, session(sub, "Alex"), "PUT", path+"/membership", "", []byte(`{"joined":true}`), 200)
	}
	joined := join("bob", true, 200)
	require.True(t, joined.Joined)
	require.Equal(t, 3, joined.MemberCount)
	require.Equal(t, []domain.Person{{Sub: "alice", Name: "Alex"}, {Sub: "bob", Name: "Alex"}, {Sub: "owner", Name: "Zoe"}}, members())
	other := call[domain.Team](h, "bob", "POST", "/teams", map[string]string{"name": "API"}, 201)
	list := call[items[domain.Team]](h, "bob", "GET", "/teams", nil, 200)
	require.Equal(t, []domain.Team{other, joined}, list.Items)
	call[any](h, "owner", "PATCH", path, map[string]string{"name": "API"}, 409)
	call[any](h, "bob", "PATCH", path, map[string]string{"name": "Not mine"}, 403)
	call[any](h, "bob", "PATCH", path, map[string]bool{"archived": true}, 403)
	call[any](h, "owner", "PUT", path+"/membership", map[string]any{"joined": false, "sub": "bob"}, 400)
	call[any](h, "admin", "PUT", path+"/membership", map[string]any{"joined": true, "memberSub": "other"}, 400)
	call[any](h, "admin", "PATCH", path, map[string]string{"creatorSub": "bob"}, 400)
	call[any](h, "admin", "DELETE", path, nil, 404)
	updated := call[domain.Team](h, "admin", "PATCH", path, map[string]string{"name": "  Support Desk  ", "description": ""}, 200)
	require.Equal(t, "Support Desk", updated.Name)
	require.Empty(t, updated.Description)
	require.False(t, updated.Joined)
	require.Equal(t, 3, updated.MemberCount)
	require.False(t, join("owner", false, 200).Joined)
	archived := call[domain.Team](h, "owner", "PATCH", path, map[string]bool{"archived": true}, 200)
	require.True(t, archived.Archived)
	require.False(t, archived.Joined)
	require.Equal(t, 2, archived.MemberCount)
	require.Equal(t, archived, call[items[domain.Team]](h, "owner", "GET", "/teams", nil, 200).Items[1])
	require.True(t, join("alice", true, 200).Joined, "an existing member can retry the PUT")
	join("owner", true, 409)
	require.Equal(t, 1, join("alice", false, 200).MemberCount)
	require.Equal(t, 1, join("alice", false, 200).MemberCount)
	require.Equal(t, 0, join("bob", false, 200).MemberCount)
	require.Equal(t, []domain.Person{}, members())
	join("alice", true, 409)
	restored := call[domain.Team](h, "admin", "PATCH", path, map[string]bool{"archived": false}, 200)
	require.False(t, restored.Archived)
	require.False(t, restored.Joined)
	require.Equal(t, 1, join("bob", true, 200).MemberCount)
}

func TestTeamRequestValidation(t *testing.T) {
	h := newHarness(t)
	team := call[domain.Team](h, "owner", "POST", "/teams", map[string]string{"name": strings.Repeat("あ", 60), "description": strings.Repeat("x", 4096)}, 201)
	path := "/teams/" + team.ID
	for _, body := range []map[string]any{
		{"name": " "}, {"name": strings.Repeat("あ", 61)}, {"name": nil}, {"name": "A\x00B"},
		{"name": "New", "description": strings.Repeat("あ", 1366)}, {"name": "New", "description": nil},
		{"name": "New", "description": "A\x00B"}, {"name": "New", "creatorSub": "someone"}, {"name": "New", "joined": true},
	} {
		call[any](h, "owner", "POST", "/teams", body, 400)
		call[any](h, "owner", "PATCH", path, body, 400)
	}
	call[any](h, "owner", "POST", "/teams", map[string]any{"name": "New", "archived": false}, 400)
	call[any](h, "owner", "PATCH", path, map[string]any{"archived": nil}, 400)
	for _, body := range []map[string]any{{}, {"joined": nil}, {"joined": 1}, {"joined": "false"}, {"joined": false, "name": "Other"}} {
		call[any](h, "owner", "PUT", path+"/membership", body, 400)
	}
	require.Equal(t, []domain.Team{team}, call[items[domain.Team]](h, "owner", "GET", "/teams", nil, 200).Items)
	for _, raw := range []string{`{"team":"none"}`, `{"team":null}`, `{"team":[null]}`, `{"team":["me"]}`, `{"team":[""]}`} {
		call[any](h, "owner", "GET", "/issues?filter="+url.QueryEscape(raw), nil, 400)
		call[any](h, "owner", "GET", "/issue-groups?groupBy=status&filter="+url.QueryEscape(raw), nil, 400)
		call[any](h, "owner", "POST", "/views", map[string]any{"name": "Invalid", "filter": json.RawMessage(raw)}, 400)
	}
}

func TestTeamIssueResponsibility(t *testing.T) {
	h := newHarness(t)
	legacy := call[domain.Issue](h, "reporter", "POST", "/issues", map[string]any{"title": "Existing", "type": "task", "assigneeSub": "sam"}, 201)
	path := "/issues/" + legacy.ID
	team := call[domain.Team](h, "owner", "POST", "/teams", map[string]string{"name": "Alpha"}, 201)
	other := call[domain.Team](h, "owner", "POST", "/teams", map[string]string{"name": "Beta"}, 201)
	call[domain.Team](h, "member", "PUT", "/teams/"+team.ID+"/membership", map[string]bool{"joined": true}, 200)
	before := call[map[string]any](h, "member", "GET", path, nil, 200)
	require.Contains(t, before, "teamId")
	require.Nil(t, before["teamId"])
	require.Equal(t, legacy, call[domain.Issue](h, "member", "GET", path, nil, 200))
	assigned := call[domain.Issue](h, "outsider", "PATCH", path, map[string]string{"teamId": team.ID}, 200)
	require.Equal(t, &team.ID, assigned.TeamID)
	require.Equal(t, legacy.Assignee, assigned.Assignee)
	require.Equal(t, legacy.Reporter, assigned.Reporter)
	require.Nil(t, assigned.Delegator)
	call[any](h, "owner", "DELETE", path, nil, 403)
	epic := call[domain.Issue](h, "owner", "POST", "/issues", map[string]string{"title": "Container", "type": "epic", "teamId": team.ID}, 201)
	child := call[domain.Issue](h, "member", "POST", "/issues", map[string]string{"title": "Child", "type": "task", "teamId": team.ID, "parentId": epic.ID, "assigneeSub": "member"}, 201)
	require.Equal(t, &team.ID, child.TeamID)
	unowned := call[domain.Issue](h, "owner", "POST", "/issues", map[string]any{"title": "No team", "type": "task", "teamId": nil, "assigneeSub": "sam"}, 201)
	beta := call[domain.Issue](h, "owner", "POST", "/issues", map[string]string{"title": "Other team", "type": "task", "teamId": other.ID, "assigneeSub": "sam"}, 201)
	for _, status := range call[items[domain.Status]](h, "owner", "GET", "/statuses", nil, 200).Items {
		if status.Category == "canceled" || status.Category == "completed" {
			call[domain.Issue](h, "owner", "POST", "/issues", map[string]string{"title": status.Name, "type": "task", "teamId": team.ID, "statusId": status.ID}, 201)
		}
	}
	removed := call[domain.Issue](h, "owner", "POST", "/issues", map[string]string{"title": "Removed", "type": "task", "teamId": team.ID}, 201)
	call[any](h, "admin", "DELETE", "/issues/"+removed.ID, nil, 204)
	teams := call[items[domain.Team]](h, "member", "GET", "/teams", nil, 200).Items
	require.Len(t, teams, 2)
	require.Equal(t, 2, teams[0].MemberCount)
	require.Equal(t, 3, teams[0].OpenIssueCount, "include containers, not canceled, completed or deleted issues")
	require.True(t, teams[0].Joined)
	require.Equal(t, 1, teams[1].OpenIssueCount)
	require.False(t, teams[1].Joined)

	filter := domain.Filter{Team: []string{team.ID, "none"}, Assignee: []string{"me"}}
	view := call[domain.View](h, "admin", "POST", "/views", map[string]any{"name": "Our work", "filter": filter, "shared": true}, 201)
	require.Equal(t, filter, view.Filter)
	shared := call[items[domain.View]](h, "sam", "GET", "/views", nil, 200).Items
	require.Equal(t, []domain.View{view}, shared)
	query := func(filter domain.Filter) string {
		t.Helper()
		data, err := json.Marshal(filter)
		require.NoError(t, err)
		return url.QueryEscape(string(data))
	}
	q := query(shared[0].Filter)
	page := call[store.Page](h, "sam", "GET", "/issues?sort=number&filter="+q, nil, 200)
	require.Len(t, page.Items, 2)
	require.Equal(t, legacy.ID, page.Items[0].ID)
	require.Equal(t, &team.ID, page.Items[0].TeamID)
	require.Equal(t, unowned.ID, page.Items[1].ID)
	require.Nil(t, page.Items[1].TeamID)
	groups := call[items[domain.IssueGroupSummary]](h, "sam", "GET", "/issue-groups?groupBy=status&filter="+q, nil, 200).Items
	require.Len(t, groups, 1)
	require.Equal(t, 2, groups[0].Count)
	groups = call[items[domain.IssueGroupSummary]](h, "member", "GET", "/issue-groups?groupBy=epic&filter="+q, nil, 200).Items
	require.Len(t, groups, 1)
	require.Equal(t, 1, groups[0].Count)
	require.Equal(t, epic.ID, groups[0].Key)
	require.NotNil(t, groups[0].Header)
	require.Equal(t, &team.ID, groups[0].Header.TeamID)
	filter.Team = []string{team.ID, other.ID}
	view = call[domain.View](h, "admin", "PATCH", "/views/"+view.ID, map[string]any{"filter": filter}, 200)
	require.Equal(t, filter, view.Filter)
	page = call[store.Page](h, "sam", "GET", "/issues?sort=number&filter="+query(view.Filter), nil, 200)
	require.Len(t, page.Items, 2)
	require.Equal(t, legacy.ID, page.Items[0].ID)
	require.Equal(t, beta.ID, page.Items[1].ID)

	archived := call[domain.Team](h, "admin", "PATCH", "/teams/"+team.ID, map[string]bool{"archived": true}, 200)
	require.Equal(t, 3, archived.OpenIssueCount)
	kept := call[domain.Issue](h, "outsider", "PATCH", path, map[string]string{"title": "Unrelated edit", "teamId": team.ID}, 200)
	require.Equal(t, &team.ID, kept.TeamID)
	kept = call[domain.Issue](h, "outsider", "PATCH", path, map[string]string{"priority": "high"}, 200)
	require.Equal(t, &team.ID, kept.TeamID)
	call[any](h, "member", "POST", "/issues", map[string]string{"title": "Too late", "type": "task", "teamId": team.ID}, 400)
	cleared := call[domain.Issue](h, "member", "PATCH", path, map[string]any{"teamId": nil}, 200)
	require.Nil(t, cleared.TeamID)
	require.Equal(t, legacy.Assignee, cleared.Assignee)
	require.Equal(t, legacy.Reporter, cleared.Reporter)
	require.Nil(t, cleared.Delegator)
	call[any](h, "owner", "PATCH", path, map[string]string{"teamId": team.ID}, 400)
	var changes []domain.Activity
	for _, item := range call[items[domain.TimelineItem]](h, "observer", "GET", path+"/timeline", nil, 200).Items {
		if item.Activity != nil {
			require.NotContains(t, []string{"assignee", "delegator"}, item.Activity.Field)
			if item.Activity.Field == "team" {
				changes = append(changes, *item.Activity)
			}
		}
	}
	require.Len(t, changes, 2)
	require.Nil(t, changes[0].From)
	require.Equal(t, team.ID, changes[0].To)
	require.Equal(t, "outsider", changes[0].Actor.Sub)
	require.Equal(t, team.ID, changes[1].From)
	require.Nil(t, changes[1].To)
	require.Equal(t, "member", changes[1].Actor.Sub)
}

func TestTeamWorkspaceIsolation(t *testing.T) {
	h := newHarness(t)
	require.NoError(t, h.database.EnsureWorkspace(t.Context(), "pj-other"))
	var foreign domain.Team
	require.NoError(t, h.database.InWorkspace(t.Context(), "pj-other", true, func(tx *store.Tx) error {
		actor := domain.Actor{Person: domain.Person{Sub: "owner", Name: "Other workspace"}, Kind: "person"}
		var err error
		foreign, err = tx.CreateTeam(store.TeamCreate{Name: "Support"}, actor)
		if err != nil {
			return err
		}
		_, err = tx.CreateIssue(store.IssueCreate{Title: "Foreign work", Type: "task", TeamID: &foreign.ID}, actor.Person, nil)
		return err
	}))
	local := call[domain.Team](h, "owner", "POST", "/teams", map[string]string{"name": "Support"}, 201)
	require.Equal(t, []domain.Team{local}, call[items[domain.Team]](h, "owner", "GET", "/teams", nil, 200).Items)
	foreignPath := "/teams/" + foreign.ID
	call[any](h, "admin", "GET", foreignPath+"/members", nil, 404)
	call[any](h, "owner", "PUT", foreignPath+"/membership", map[string]bool{"joined": false}, 404)
	call[any](h, "admin", "PATCH", foreignPath, map[string]bool{"archived": true}, 404)
	issue := call[domain.Issue](h, "owner", "POST", "/issues", map[string]string{"title": "Local work", "type": "task", "teamId": local.ID}, 201)
	for _, id := range []string{foreign.ID, "01ARZ3NDEKTSV4RRFFQ69G5FAV", "", "none"} {
		body := call[struct {
			Code   string              `json:"error"`
			Issues []domain.FieldError `json:"issues"`
		}](h, "admin", "POST", "/issues", map[string]string{"title": "Invalid", "type": "task", "teamId": id}, 400)
		require.Equal(t, "invalid", body.Code)
		require.Len(t, body.Issues, 1)
		require.Equal(t, "teamId", body.Issues[0].Path)
		call[any](h, "owner", "PATCH", "/issues/"+issue.ID, map[string]string{"teamId": id}, 400)
	}
	call[any](h, "admin", "PATCH", "/issues/"+issue.ID, map[string]any{"teamId": []string{local.ID}}, 400)
	require.Equal(t, issue, call[domain.Issue](h, "admin", "GET", "/issues/"+issue.ID, nil, 200))
	q := url.QueryEscape(`{"team":["` + foreign.ID + `"]}`)
	require.Empty(t, call[store.Page](h, "admin", "GET", "/issues?filter="+q, nil, 200).Items)
	require.Empty(t, call[items[domain.IssueGroupSummary]](h, "admin", "GET", "/issue-groups?groupBy=status&filter="+q, nil, 200).Items)
}

func TestTeamAccessKeys(t *testing.T) {
	private, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	require.NoError(t, err)
	signer := accesskey.NewES256Signer("team-test", private)
	jwks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _ = json.NewEncoder(w).Encode(signer.JWKS()) }))
	t.Cleanup(jwks.Close)
	issuer := accesskey.IssuerURL(jwks.URL)
	h := newHarnessTrusting(t, identity.Trust{AccessIssuer: issuer, AccessAudience: "tracker"})
	assertion := func(subject accesskey.Subject, scopes ...string) string {
		value, err := signer.Sign(accesskey.Claims{Issuer: issuer, Audience: "tracker", Project: "pj-test", KeyName: "ak-test", Subject: subject,
			Scopes: scopes, JTI: "test", IssuedAt: time.Now(), ExpiresAt: time.Now().Add(time.Minute)})
		require.NoError(t, err)
		return "Bearer " + value
	}
	create := []byte(`{"name":"Support"}`)
	response := rawCall(t, h, "Bearer "+token("admin"), "POST", "/teams", "create-team", create, 201)
	var team domain.Team
	require.NoError(t, json.Unmarshal(response, &team))
	path := "/teams/" + team.ID
	agent := call[domain.Agent](h, "admin", "POST", "/agents", store.AgentCreate{Handle: "astra", Name: "Astra", OwnerSub: "admin"}, 201)
	user := accesskey.Subject{Kind: accesskey.SubjectUser, ID: "admin"}
	for _, subject := range []accesskey.Subject{user, {Kind: accesskey.SubjectExternal, ID: agent.Handle}} {
		bearer := assertion(subject, scopeRead, scopeWrite)
		list := rawCall(t, h, bearer, "GET", "/teams", "", nil, 200)
		var got items[domain.Team]
		require.NoError(t, json.Unmarshal(list, &got))
		require.Len(t, got.Items, 1)
		require.Equal(t, subject.Kind == accesskey.SubjectUser, got.Items[0].Joined)
		rawCall(t, h, bearer, "GET", path+"/members", "", nil, 200)
		// The human creator's cached success must not bypass the key restriction.
		denied := rawCall(t, h, bearer, "POST", "/teams", "create-team", create, 403)
		require.Contains(t, string(denied), `"error":"forbidden"`)
		rawCall(t, h, bearer, "POST", "/teams", "", []byte(`{"name":"Another"}`), 403)
		rawCall(t, h, bearer, "PUT", path+"/membership", "", []byte(`{"joined":true}`), 403)
		rawCall(t, h, bearer, "PATCH", path, "", []byte(`{"archived":true}`), 403)
		issue := call[domain.Issue](h, "sam", "POST", "/issues", map[string]string{"title": "Work", "type": "task", "assigneeSub": "sam"}, 201)
		data := rawCall(t, h, bearer, "PATCH", "/issues/"+issue.ID, "", []byte(`{"teamId":"`+team.ID+`"}`), 200)
		var updated domain.Issue
		require.NoError(t, json.Unmarshal(data, &updated))
		require.Equal(t, &team.ID, updated.TeamID)
		require.Equal(t, issue.Assignee, updated.Assignee)
		require.Nil(t, updated.Delegator)
	}
	denied := rawCall(t, h, assertion(user, scopeWrite), "GET", "/teams", "", nil, 403)
	require.Contains(t, string(denied), `"error":"insufficient_scope"`)
}
