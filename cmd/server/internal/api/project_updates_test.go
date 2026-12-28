package api

import (
	"encoding/base64"
	"encoding/json"
	"slices"
	"strings"
	"testing"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/stretchr/testify/require"
)

func TestProjectCoordination(t *testing.T) {
	h := newHarness(t)
	alpha := call[domain.Team](h, "owner", "POST", "/teams", map[string]string{"name": "Alpha"}, 201)
	beta := call[domain.Team](h, "owner", "POST", "/teams", map[string]string{"name": "Beta"}, 201)
	agent := call[domain.Agent](h, "admin", "POST", "/agents", store.AgentCreate{Handle: "astra", Name: "Astra", OwnerSub: "admin"}, 201)
	require.NoError(t, h.database.EnsureWorkspace(t.Context(), "other"))
	var foreign domain.Team
	var foreignProject domain.Project
	require.NoError(t, h.database.InWorkspace(t.Context(), "other", true, func(tx *store.Tx) error {
		actor := domain.Actor{Person: domain.Person{Sub: "owner", Name: "Owner"}}
		var err error
		foreign, err = tx.CreateTeam(store.TeamCreate{Name: "Alpha"}, actor)
		if err != nil {
			return err
		}
		foreignProject, err = tx.CreateProject(store.ProjectCreate{Name: "Private", TeamIDs: []string{foreign.ID}}, actor)
		return err
	}))
	foreignPath := "/projects/" + foreignProject.ID + "/updates"
	call[any](h, "admin", "GET", foreignPath, nil, 404)
	call[any](h, "admin", "POST", foreignPath, store.ProjectUpdateCreate{Health: "off_track", Body: "Wrong workspace"}, 404)

	claims := []byte(`{"sub":"viewer","name":"Taylor","email":"private@example.test"}`)
	bearer := "Bearer " + base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"none"}`)) + "." + base64.RawURLEncoding.EncodeToString(claims) + "."
	ids := []string{alpha.ID, beta.ID}
	slices.Sort(ids)
	input := []byte(`{"name":"Launch","leadSub":"viewer","teamIds":["` + ids[1] + `","` + ids[0] + `"]}`)
	var project domain.Project
	require.NoError(t, json.Unmarshal(rawCall(t, h, bearer, "POST", "/projects", "", input, 201), &project))
	path := "/projects/" + project.ID
	require.Equal(t, &domain.Person{Sub: "viewer", Name: "Taylor"}, project.Lead)
	require.Equal(t, ids, project.TeamIDs)
	require.Equal(t, project, call[domain.Project](h, "reader", "GET", path, nil, 200))
	issue := call[domain.Issue](h, "other", "POST", "/issues", map[string]string{
		"title": "Prepare", "type": "task", "assigneeSub": "sam", "projectId": project.ID,
	}, 201)
	for _, invalid := range []map[string]any{
		{"leadSub": "agent:" + agent.ID}, {"teamIds": []string{alpha.ID, alpha.ID}},
		{"teamIds": []string{alpha.ID, foreign.ID}}, {"teamIds": []string{"01ARZ3NDEKTSV4RRFFQ69G5FAV"}},
	} {
		invalid["name"] = "Invalid"
		call[any](h, "viewer", "PATCH", path, invalid, 400)
		call[any](h, "viewer", "POST", "/projects", invalid, 400)
	}
	call[any](h, "viewer", "PATCH", path, map[string]any{"leadSub": "sam", "archived": true}, 403)
	call[any](h, "viewer", "PATCH", "/teams/"+alpha.ID, map[string]any{"name": "Take over"}, 403)
	call[any](h, "owner", "PATCH", "/teams/"+alpha.ID, map[string]bool{"archived": true}, 200)
	kept := call[domain.Project](h, "viewer", "PATCH", path, map[string]any{"outcome": "No setup", "teamIds": []string{alpha.ID}}, 200)
	require.Equal(t, project.Lead, kept.Lead)
	require.Equal(t, project.Name, kept.Name)
	require.Equal(t, []string{alpha.ID}, kept.TeamIDs)
	changed := call[domain.Project](h, "viewer", "PATCH", path, map[string]string{"leadSub": "alex"}, 200)
	require.Equal(t, &domain.Person{Sub: "alex", Name: "alex"}, changed.Lead)
	require.Equal(t, kept.TeamIDs, changed.TeamIDs)
	call[any](h, "admin", "PATCH", path, map[string]bool{"archived": true}, 200)
	call[any](h, "viewer", "PATCH", path, map[string]string{"leadSub": "new"}, 400)
	call[any](h, "viewer", "PATCH", path, map[string]any{"teamIds": ids}, 400)
	cleared := call[domain.Project](h, "viewer", "PATCH", path, map[string]any{"leadSub": nil, "teamIds": []string{}}, 200)
	require.Nil(t, cleared.Lead)
	require.Equal(t, []string{}, cleared.TeamIDs)
	require.Equal(t, kept.Outcome, cleared.Outcome)
	require.True(t, cleared.Archived)
	call[any](h, "admin", "PATCH", path, map[string]any{"archived": false, "teamIds": ids}, 400)
	call[any](h, "viewer", "POST", "/projects", map[string]any{"name": "Invalid", "teamIds": ids}, 400)
	require.Equal(t, cleared, call[domain.Project](h, "viewer", "GET", path, nil, 200))
	restored := call[domain.Project](h, "admin", "PATCH", path, map[string]any{"archived": false, "teamIds": []string{beta.ID}}, 200)
	require.Equal(t, []string{beta.ID}, restored.TeamIDs)
	require.Equal(t, issue, call[domain.Issue](h, "reader", "GET", "/issues/"+issue.ID, nil, 200))
	call[any](h, "admin", "DELETE", "/issues/"+issue.ID, nil, 204)
	call[any](h, "admin", "DELETE", path, nil, 204)
	for _, id := range ids {
		members := call[items[domain.Person]](h, "reader", "GET", "/teams/"+id+"/members", nil, 200)
		require.Equal(t, []domain.Person{{Sub: "owner", Name: "owner"}}, members.Items)
	}
}

func TestProjectUpdates(t *testing.T) {
	h := newHarness(t)
	project := call[domain.Project](h, "viewer", "POST", "/projects", map[string]any{"name": "Launch", "leadSub": nil, "phase": "active"}, 201)
	path := "/projects/" + project.ID
	updates := path + "/updates"
	call[any](h, "", "GET", updates, nil, 401)
	call[any](h, "", "POST", updates, map[string]any{}, 401)
	for _, query := range []string{"limit=", "limit=0", "limit=-1", "limit=101", "limit=1.5", "cursor=invalid"} {
		call[any](h, "viewer", "GET", updates+"?"+query, nil, 400)
	}
	body := strings.Repeat("あ", 2730) + "\n "
	for _, invalid := range []map[string]any{
		{"body": "Missing health"}, {"health": "on_track"}, {"health": nil, "body": "No"}, {"health": "good", "body": "No"},
		{"health": "on_track", "body": nil}, {"health": "at_risk", "body": "\n　\t"}, {"health": "on_track", "body": "a\x00b"},
		{"health": "off_track", "body": body + "!"}, {"health": "at_risk", "body": "No", "author": map[string]string{"sub": "admin"}},
		{"health": "on_track", "body": "No", "createdAt": "2026-01-01T00:00:00Z"}, {"health": "on_track", "body": "No", "projectId": project.ID},
	} {
		call[any](h, "viewer", "POST", updates, invalid, 400)
	}
	require.Equal(t, store.ProjectUpdatePage{Items: []domain.ProjectUpdate{}}, call[store.ProjectUpdatePage](h, "viewer", "GET", updates, nil, 200))
	input, err := json.Marshal(store.ProjectUpdateCreate{Health: "at_risk", Body: body})
	require.NoError(t, err)
	post := func() []byte { return rawCall(t, h, "Bearer "+token("viewer"), "POST", updates, "post-once", input, 201) }
	first := post()
	require.Equal(t, first, post())
	var report domain.ProjectUpdate
	require.NoError(t, json.Unmarshal(first, &report))
	require.Equal(t, domain.Person{Sub: "viewer", Name: "viewer"}, report.Author)
	require.Equal(t, project.ID, report.ProjectID)
	require.True(t, domain.ValidID(report.ID))
	require.Equal(t, body, report.Body)
	require.Equal(t, "at_risk", report.Health)
	second := call[domain.ProjectUpdate](h, "writer", "POST", updates, store.ProjectUpdateCreate{Health: "off_track", Body: "**Late**"}, 201)
	require.Equal(t, domain.Person{Sub: "writer", Name: "writer"}, second.Author)
	page := call[store.ProjectUpdatePage](h, "reader", "GET", updates+"?limit=1", nil, 200)
	require.Equal(t, []domain.ProjectUpdate{second}, page.Items)
	require.NotNil(t, page.NextCursor)
	other := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "Other"}, 201)
	otherPath := "/projects/" + other.ID
	call[any](h, "reader", "GET", otherPath+"/updates?cursor="+*page.NextCursor, nil, 400)
	call[any](h, "viewer", "POST", otherPath+"/milestones", map[string]string{"name": "Prototype"}, 201)
	call[any](h, "admin", "DELETE", otherPath, nil, 409)
	archived := call[domain.Project](h, "admin", "PATCH", path, map[string]bool{"archived": true}, 200)
	require.Equal(t, project.Phase, archived.Phase)
	require.Equal(t, &second.Health, archived.Health)
	require.Equal(t, &second.CreatedAt, archived.LastUpdateAt)
	call[any](h, "viewer", "POST", updates, store.ProjectUpdateCreate{Health: "on_track", Body: "Too late"}, 409)
	call[any](h, "viewer", "DELETE", path, nil, 403)
	require.Equal(t, "conflict", call[httpx.Error](h, "admin", "DELETE", path, nil, 409).Code)
	last := call[store.ProjectUpdatePage](h, "reader", "GET", updates+"?limit=100&cursor="+*page.NextCursor, nil, 200)
	require.Equal(t, []domain.ProjectUpdate{report}, last.Items)
	require.Nil(t, last.NextCursor)
	call[any](h, "admin", "PATCH", updates+"/"+report.ID, map[string]string{"body": "Rewrite"}, 404)
	call[any](h, "admin", "DELETE", updates+"/"+report.ID, nil, 404)
	require.Equal(t, []domain.ProjectUpdate{second, report}, call[store.ProjectUpdatePage](h, "viewer", "GET", updates, nil, 200).Items)
}

func TestProjectUpdateAgentHistory(t *testing.T) {
	h := newHarness(t)
	agent := call[domain.Agent](h, "admin", "POST", "/agents", store.AgentCreate{Handle: "astra", Name: "Astra", OwnerSub: "admin"}, 201)
	project := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "Delivery"}, 201)
	path := "/projects/" + project.ID + "/updates"
	require.NoError(t, h.database.InWorkspace(t.Context(), "pj-test", true, func(tx *store.Tx) error {
		actor, err := tx.AgentBySubject(agent.Handle)
		if err != nil {
			return err
		}
		for range 21 {
			if _, err := tx.PostProjectUpdate(project.ID, store.ProjectUpdateCreate{Health: "on_track", Body: "Progress"}, actor); err != nil {
				return err
			}
		}
		return nil
	}))
	page := call[struct {
		Items []struct {
			Author struct {
				Kind string `json:"kind"`
				Sub  string `json:"sub"`
			} `json:"author"`
		} `json:"items"`
		NextCursor string `json:"nextCursor"`
	}](h, "viewer", "GET", path, nil, 200)
	require.Len(t, page.Items, 20)
	require.Equal(t, "agent", page.Items[0].Author.Kind)
	require.Equal(t, "agent:"+agent.ID, page.Items[0].Author.Sub)
	require.NotEmpty(t, page.NextCursor)
	tail := call[store.ProjectUpdatePage](h, "viewer", "GET", path+"?cursor="+page.NextCursor, nil, 200)
	require.Len(t, tail.Items, 1)
	require.Nil(t, tail.NextCursor)
	require.Equal(t, agent.Person(), tail.Items[0].Author)
}
