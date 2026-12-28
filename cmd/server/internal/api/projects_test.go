package api

import (
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/stretchr/testify/require"
)

func TestProjectLifecycleAndAuthorization(t *testing.T) {
	h := newHarness(t)
	call[any](h, "", "GET", "/projects", nil, 401)
	list := call[items[domain.Project]](h, "viewer", "GET", "/projects", nil, 200)
	require.NotNil(t, list.Items)
	require.Empty(t, list.Items)
	project := call[domain.Project](h, "viewer", "POST", "/projects", map[string]any{"name": "Dashboard", "description": "Product area", "color": "blue"}, 201)
	require.Equal(t, "Product area", project.Description)
	require.Equal(t, "blue", project.Color)
	require.False(t, project.Archived)
	got := call[domain.Project](h, "viewer", "GET", "/projects/"+project.ID, nil, 200)
	require.Equal(t, project, got)
	call[any](h, "viewer", "POST", "/projects", map[string]string{"name": "Dashboard"}, 409)
	other := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "API"}, 201)
	require.Equal(t, "gray", other.Color)
	call[any](h, "viewer", "PATCH", "/projects/"+other.ID, map[string]string{"name": "Dashboard"}, 409)
	for _, archived := range []bool{false, true} {
		call[any](h, "viewer", "PATCH", "/projects/"+project.ID, map[string]bool{"archived": archived}, 403)
	}
	call[any](h, "viewer", "DELETE", "/projects/"+other.ID, nil, 403)
	got = call[domain.Project](h, "viewer", "PATCH", "/projects/"+project.ID, map[string]string{"description": "Updated", "color": "purple"}, 200)
	require.Equal(t, "Updated", got.Description)
	require.Equal(t, "purple", got.Color)
	issue := call[domain.Issue](h, "viewer", "POST", "/issues", map[string]any{"title": "Assigned", "type": "task", "projectId": project.ID}, 201)
	require.Equal(t, &project.ID, issue.ProjectID)
	errBody := call[httpx.Error](h, "admin", "DELETE", "/projects/"+project.ID, nil, 409)
	require.Equal(t, "conflict", errBody.Code)
	page := call[store.Page](h, "viewer", "GET", "/issues?filter="+url.QueryEscape(`{"project":["`+project.ID+`"]}`), nil, 200)
	require.Len(t, page.Items, 1)
	require.Equal(t, &project.ID, page.Items[0].ProjectID)
	view := call[domain.View](h, "viewer", "POST", "/views", map[string]any{"name": "Project work", "filter": domain.Filter{Project: []string{project.ID, "none"}}}, 201)
	require.Equal(t, []string{project.ID, "none"}, view.Filter.Project)
	got = call[domain.Project](h, "admin", "PATCH", "/projects/"+project.ID, map[string]bool{"archived": true}, 200)
	require.True(t, got.Archived)
	require.Equal(t, 1, got.IssueCount)
	require.Equal(t, 1, got.OpenIssueCount)
	list = call[items[domain.Project]](h, "viewer", "GET", "/projects", nil, 200)
	require.Len(t, list.Items, 1)
	list = call[items[domain.Project]](h, "viewer", "GET", "/projects?includeArchived=true", nil, 200)
	require.Len(t, list.Items, 2)
	call[domain.Project](h, "viewer", "GET", "/projects/"+project.ID, nil, 200)
	call[domain.Issue](h, "viewer", "PATCH", "/issues/"+issue.ID, map[string]string{"title": "Still assigned", "projectId": project.ID}, 200)
	for _, id := range []string{project.ID, "01ARZ3NDEKTSV4RRFFQ69G5FAV", ""} {
		body := call[struct {
			Code   string              `json:"error"`
			Issues []domain.FieldError `json:"issues"`
		}](h, "viewer", "POST", "/issues", map[string]any{"title": "Invalid", "type": "task", "projectId": id}, 400)
		require.Equal(t, "invalid", body.Code)
		require.Len(t, body.Issues, 1)
		require.Equal(t, "projectId", body.Issues[0].Path)
	}
	issue = call[domain.Issue](h, "viewer", "PATCH", "/issues/"+issue.ID, map[string]any{"projectId": nil}, 200)
	require.Nil(t, issue.ProjectID)
	call[any](h, "viewer", "PATCH", "/issues/"+issue.ID, map[string]string{"projectId": project.ID}, 400)
	timeline := call[items[domain.TimelineItem]](h, "viewer", "GET", "/issues/"+issue.ID+"/timeline", nil, 200)
	var changes []domain.Activity
	for _, item := range timeline.Items {
		if item.Activity != nil && item.Activity.Field == "project" {
			changes = append(changes, *item.Activity)
		}
	}
	require.Len(t, changes, 1)
	require.Equal(t, project.ID, changes[0].From)
	require.Nil(t, changes[0].To)
	got = call[domain.Project](h, "admin", "PATCH", "/projects/"+project.ID, map[string]bool{"archived": false}, 200)
	require.False(t, got.Archived)
	call[any](h, "admin", "DELETE", "/projects/"+project.ID, nil, 204)
	call[any](h, "viewer", "GET", "/projects/"+project.ID, nil, 404)
	call[any](h, "admin", "DELETE", "/projects/"+project.ID, nil, 404)
	call[any](h, "viewer", "PATCH", "/projects/"+project.ID, map[string]string{"name": "Missing"}, 404)
	page = call[store.Page](h, "viewer", "GET", "/issues?filter="+url.QueryEscape(`{"project":["none"]}`), nil, 200)
	require.Len(t, page.Items, 1)
	require.Nil(t, page.Items[0].ProjectID)
}

func TestProjectDeliveryAndScopedProgress(t *testing.T) {
	h := newHarness(t)
	other := call[map[string]json.RawMessage](h, "viewer", "POST", "/projects", map[string]string{"name": "Other"}, 201)
	require.JSONEq(t, `""`, string(other["outcome"]))
	require.JSONEq(t, `null`, string(other["startDate"]))
	require.JSONEq(t, `null`, string(other["targetDate"]))
	require.JSONEq(t, `0`, string(other["documentCount"]))
	require.JSONEq(t, `null`, string(other["phase"]))
	require.JSONEq(t, `null`, string(other["lead"]))
	require.JSONEq(t, `[]`, string(other["teamIds"]))
	require.JSONEq(t, `null`, string(other["health"]))
	require.JSONEq(t, `null`, string(other["lastUpdateAt"]))
	require.JSONEq(t, `{"total":0,"completed":0,"points":{"total":0,"completed":0}}`, string(other["progress"]))
	var otherID string
	require.NoError(t, json.Unmarshal(other["id"], &otherID))

	outcome := strings.Repeat("あ", 341) + "!"
	project := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{
		"name": "Launch", "description": "Notes", "outcome": outcome, "startDate": "2028-01-01", "targetDate": "2028-02-29", "phase": "active",
	}, 201)
	path := "/projects/" + project.ID
	require.Equal(t, outcome, project.Outcome)
	require.Equal(t, new("2028-01-01"), project.StartDate)
	require.Equal(t, new("2028-02-29"), project.TargetDate)
	require.Equal(t, new("active"), project.Phase)
	require.Equal(t, project, call[domain.Project](h, "viewer", "GET", path, nil, 200))

	story := call[domain.Issue](h, "viewer", "POST", "/issues", map[string]string{
		"title": "Sign up", "type": "story", "projectId": project.ID, "estimate": "XL",
	}, 201)
	task := call[domain.Issue](h, "viewer", "POST", "/issues", map[string]string{
		"title": "Form", "type": "task", "projectId": project.ID, "parentId": story.ID, "estimate": "S",
	}, 201)
	call[domain.Issue](h, "viewer", "POST", "/issues", map[string]string{
		"title": "Email", "type": "task", "projectId": otherID, "parentId": story.ID, "estimate": "XL",
	}, 201)
	call[any](h, "viewer", "PATCH", path, map[string]any{"archived": true, "phase": "completed"}, 403)
	updated := call[domain.Project](h, "viewer", "PATCH", path, map[string]string{"phase": "completed"}, 200)
	require.Equal(t, project.Outcome, updated.Outcome)
	require.Equal(t, project.StartDate, updated.StartDate)
	require.Equal(t, project.TargetDate, updated.TargetDate)
	require.Equal(t, new("completed"), updated.Phase)
	require.False(t, updated.Archived)
	require.Equal(t, 2, updated.IssueCount)
	require.Equal(t, 2, updated.OpenIssueCount)
	require.Equal(t, domain.Progress{Total: 1, Points: domain.ProgressPoints{Total: 2}}, updated.Progress)
	require.Equal(t, updated, call[domain.Project](h, "viewer", "GET", path, nil, 200))
	list := call[items[domain.Project]](h, "viewer", "GET", "/projects", nil, 200)
	require.Contains(t, list.Items, updated)
	require.Equal(t, task, call[domain.Issue](h, "viewer", "GET", "/issues/"+task.ID, nil, 200))

	archived := call[domain.Project](h, "admin", "PATCH", path, map[string]bool{"archived": true}, 200)
	require.Equal(t, updated.Phase, archived.Phase)
	cleared := call[domain.Project](h, "viewer", "PATCH", path, map[string]any{"outcome": "", "targetDate": nil, "phase": nil}, 200)
	require.Empty(t, cleared.Outcome)
	require.Equal(t, project.StartDate, cleared.StartDate)
	require.Nil(t, cleared.TargetDate)
	require.Nil(t, cleared.Phase)
	require.True(t, cleared.Archived)
	require.Equal(t, project.Description, cleared.Description)
	require.Equal(t, updated.Progress, cleared.Progress)
	require.Equal(t, cleared, call[domain.Project](h, "viewer", "GET", path, nil, 200))
}

func TestProjectDateRangeEdits(t *testing.T) {
	h := newHarness(t)
	project := call[domain.Project](h, "viewer", "POST", "/projects", map[string]any{
		"name": "Launch", "startDate": nil, "targetDate": "2028-02-29",
	}, 201)
	require.Nil(t, project.StartDate)
	path := "/projects/" + project.ID
	patch := func(input map[string]any) domain.Project {
		t.Helper()
		return call[domain.Project](h, "viewer", "PATCH", path, input, 200)
	}
	sameDay := patch(map[string]any{"startDate": "2028-02-29"})
	require.Equal(t, new("2028-02-29"), sameDay.StartDate)
	require.Equal(t, sameDay.StartDate, sameDay.TargetDate)
	for _, input := range []map[string]string{
		{"startDate": "2028-03-01"}, {"targetDate": "2028-02-28"},
	} {
		failure := call[httpx.Error](h, "viewer", "PATCH", path, input, 400)
		require.Equal(t, "invalid", failure.Code)
	}
	require.Equal(t, sameDay, call[domain.Project](h, "reader", "GET", path, nil, 200))

	// Moving both dates past the old target is one valid edit.
	moved := patch(map[string]any{"startDate": "2028-03-01", "targetDate": "2028-03-02"})
	require.Equal(t, new("2028-03-01"), moved.StartDate)
	require.Equal(t, new("2028-03-02"), moved.TargetDate)
	targetOnly := patch(map[string]any{"startDate": nil})
	require.Nil(t, targetOnly.StartDate)
	require.Equal(t, moved.TargetDate, targetOnly.TargetDate)
	startOnly := patch(map[string]any{"startDate": "9999-12-31", "targetDate": nil})
	require.Equal(t, new("9999-12-31"), startOnly.StartDate)
	require.Nil(t, startOnly.TargetDate)
	require.Equal(t, []domain.Project{startOnly}, call[items[domain.Project]](h, "reader", "GET", "/projects", nil, 200).Items)
}

func TestProjectDocumentProjectionKeepsIssueCounts(t *testing.T) {
	h := newHarness(t)
	project := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "Launch"}, 201)
	path := "/projects/" + project.ID
	doc := call[struct {
		ID string `json:"id"`
	}](h, "viewer", "POST", path+"/documents", map[string]string{"title": "Scope", "kind": "design", "body": "Initial scope"}, 201)
	call[any](h, "viewer", "PATCH", path+"/documents/"+doc.ID, map[string]any{"archived": true, "expectedRevision": 1}, 200)
	require.Equal(t, 1, call[domain.Project](h, "reader", "GET", path, nil, 200).DocumentCount)
	conflict := call[httpx.Error](h, "admin", "DELETE", path, nil, 409)
	require.Equal(t, "conflict", conflict.Code)

	call[any](h, "viewer", "POST", path+"/documents", map[string]string{"title": "Plan", "kind": "note", "body": "New scope"}, 201)
	call[any](h, "viewer", "POST", "/issues", map[string]string{"title": "Build", "type": "task", "estimate": "S", "projectId": project.ID}, 201)
	updated := call[domain.Project](h, "viewer", "PATCH", path, map[string]string{"outcome": "Ship"}, 200)
	require.Equal(t, 2, updated.DocumentCount)
	require.Equal(t, 1, updated.IssueCount)
	require.Equal(t, 1, updated.OpenIssueCount)
	require.Equal(t, domain.Progress{Total: 1, Points: domain.ProgressPoints{Total: 2}}, updated.Progress)
	other := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "Other"}, 201)
	require.Zero(t, other.DocumentCount)
	require.Equal(t, []domain.Project{updated, other}, call[items[domain.Project]](h, "reader", "GET", "/projects", nil, 200).Items)
}

func TestProjectRequestValidation(t *testing.T) {
	h := newHarness(t)
	project := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "Valid"}, 201)
	for _, input := range []map[string]any{
		{"name": ""}, {"name": " "}, {"name": strings.Repeat("あ", 61)}, {"name": nil},
		{"description": strings.Repeat("あ", 1366)}, {"description": nil},
		{"outcome": strings.Repeat("あ", 342)}, {"outcome": nil}, {"outcome": "text\x00"},
		{"startDate": ""}, {"startDate": "0000-01-01"}, {"startDate": "2026-02-29"}, {"startDate": 20260101},
		{"startDate": "2028-03-01", "targetDate": "2028-02-29"}, {"documentCount": 1},
		{"targetDate": ""}, {"targetDate": "0000-01-01"}, {"targetDate": "2026-02-29"}, {"targetDate": 20260101},
		{"phase": ""}, {"phase": "archived"}, {"phase": false}, {"progress": map[string]any{}},
		{"lead": map[string]string{"sub": "viewer"}}, {"leadName": "Spoof"}, {"leadSub": 42}, {"leadSub": ""},
		{"leadSub": " "}, {"leadSub": "person\x00"}, {"leadSub": strings.Repeat("x", 4097)}, {"leadSub": "agent:unknown"},
		{"teamIds": nil}, {"teamIds": "none"}, {"teamIds": []any{nil}}, {"teamIds": []string{"none"}},
		{"health": "on_track"}, {"lastUpdateAt": "2026-01-01T00:00:00Z"},
		{"color": "unknown"}, {"color": ""}, {"color": nil}, {"unknown": true},
	} {
		call[any](h, "viewer", "PATCH", "/projects/"+project.ID, input, 400)
		if _, present := input["name"]; !present {
			input["name"] = "Create invalid"
		}
		call[any](h, "viewer", "POST", "/projects", input, 400)
	}
	call[any](h, "admin", "PATCH", "/projects/"+project.ID, map[string]any{"archived": nil}, 400)
	call[any](h, "viewer", "POST", "/projects", map[string]any{"name": "Cannot archive on create", "archived": true}, 400)
	for _, query := range []string{"includeArchived=bad", "includeArchived=", "includeArchived=1"} {
		call[any](h, "viewer", "GET", "/projects?"+query, nil, 400)
	}
	for _, filter := range []string{`{"project":["me"]}`, `{"project":[""]}`, `{"project":"none"}`} {
		call[any](h, "viewer", "GET", "/issues?filter="+url.QueryEscape(filter), nil, 400)
	}
}

func TestProjectFieldErrorEnvelope(t *testing.T) {
	w := httptest.NewRecorder()
	writeStoreError(w, &domain.FieldError{Path: "projectId", Message: "Invalid project"})
	require.Equal(t, 400, w.Code)
	require.JSONEq(t, `{"error":"invalid","message":"Invalid project","issues":[{"path":"projectId","message":"Invalid project"}]}`, w.Body.String())
}

func TestOpenAPIProjectContract(t *testing.T) {
	var document struct {
		Paths      map[string]map[string]json.RawMessage `json:"paths"`
		Components struct {
			Schemas map[string]struct {
				Properties map[string]json.RawMessage `json:"properties"`
				Required   []string                   `json:"required"`
			} `json:"schemas"`
		} `json:"components"`
	}
	require.NoError(t, json.Unmarshal(openapiDocument, &document))
	for path, methods := range map[string][]string{"/projects": {"get", "post"}, "/projects/{id}": {"get", "patch", "delete"}} {
		for _, method := range methods {
			require.Contains(t, document.Paths[path], method)
		}
	}
	for _, name := range []string{"Issue", "IssueSummary", "IssueCreate", "IssuePatch"} {
		require.Contains(t, document.Components.Schemas[name].Properties, "projectId")
	}
	for _, name := range []string{"Issue", "IssueSummary"} {
		require.Contains(t, document.Components.Schemas[name].Required, "projectId")
	}
	require.Contains(t, document.Components.Schemas["Filter"].Properties, "project")
	require.Contains(t, string(document.Components.Schemas["Activity"].Properties["field"]), `"project"`)
	for _, name := range []string{"Project", "ProjectCreate", "ProjectPatch"} {
		schema := document.Components.Schemas[name]
		for _, field := range []string{"outcome", "targetDate", "phase", "progress"} {
			if name == "Project" {
				require.Contains(t, schema.Properties, field)
				require.Contains(t, schema.Required, field)
			} else if field == "progress" {
				require.NotContains(t, schema.Properties, field)
			} else {
				require.Contains(t, schema.Properties, field)
				require.NotContains(t, schema.Required, field)
			}
		}
	}
}
