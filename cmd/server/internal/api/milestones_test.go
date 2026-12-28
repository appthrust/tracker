package api

import (
	"encoding/json"
	"net/url"
	"strings"
	"testing"

	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/stretchr/testify/require"
)

func TestMilestoneLifecycleAndValidation(t *testing.T) {
	h := newHarness(t)
	project := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "Launch"}, 201)
	projectPath := "/projects/" + project.ID
	path := projectPath + "/milestones"
	call[any](h, "", "GET", path, nil, 401)
	call[any](h, "viewer", "GET", "/projects/missing/milestones", nil, 404)
	list := func() []domain.Milestone {
		return call[items[domain.Milestone]](h, "reader", "GET", path, nil, 200).Items
	}
	require.Equal(t, []domain.Milestone{}, list())
	later := call[domain.Milestone](h, "viewer", "POST", path, map[string]string{"name": "  Later  "}, 201)
	require.True(t, domain.ValidID(later.ID))
	require.Equal(t, domain.Milestone{ID: later.ID, ProjectID: project.ID, Name: "Later"}, later)
	call[any](h, "admin", "DELETE", projectPath, nil, 409)
	call[any](h, "viewer", "POST", path, map[string]string{"name": "Later"}, 409)
	beta := call[domain.Milestone](h, "viewer", "POST", path, map[string]string{
		"name": "Beta", "description": strings.Repeat("あ", 1365) + "!", "targetDate": "2028-02-29",
	}, 201)
	alpha := call[domain.Milestone](h, "viewer", "POST", path, map[string]string{"name": "Alpha", "targetDate": "2028-02-29"}, 201)
	require.Equal(t, []domain.Milestone{alpha, beta, later}, list())
	itemPath := path + "/" + beta.ID
	call[any](h, "viewer", "PATCH", itemPath, map[string]string{"name": " Alpha "}, 409)
	for _, input := range []map[string]any{
		{"name": " "}, {"name": nil}, {"name": strings.Repeat("あ", 101)}, {"name": "A\x00B"},
		{"description": nil}, {"description": strings.Repeat("あ", 1366)}, {"description": "A\x00B"},
		{"targetDate": "0000-01-01"}, {"targetDate": "2027-02-29"}, {"targetDate": ""}, {"targetDate": 20270101},
		{"projectId": project.ID}, {"progress": map[string]int{}}, {"issueCount": 2},
	} {
		call[any](h, "viewer", "PATCH", itemPath, input, 400)
		if _, present := input["name"]; !present {
			input["name"] = "Invalid"
		}
		call[any](h, "viewer", "POST", path, input, 400)
	}
	beta.Name = strings.Repeat("あ", 100)
	require.Equal(t, beta, call[domain.Milestone](h, "viewer", "PATCH", itemPath, map[string]string{"name": " " + beta.Name + " "}, 200))
	beta.TargetDate = new("0001-01-01")
	require.Equal(t, beta, call[domain.Milestone](h, "viewer", "PATCH", itemPath, map[string]string{"targetDate": *beta.TargetDate}, 200))
	require.Equal(t, []domain.Milestone{beta, alpha, later}, list())
	beta.TargetDate, beta.Description = nil, ""
	require.Equal(t, beta, call[domain.Milestone](h, "viewer", "PATCH", itemPath, map[string]any{"targetDate": nil, "description": ""}, 200))
	call[domain.Project](h, "admin", "PATCH", projectPath, map[string]bool{"archived": true}, 200)
	require.Contains(t, list(), beta)
	call[any](h, "viewer", "POST", path, map[string]string{"name": "New"}, 409)
	call[any](h, "viewer", "PATCH", itemPath, map[string]string{"name": "New"}, 409)
	call[any](h, "admin", "DELETE", itemPath, nil, 409)
	call[domain.Project](h, "admin", "PATCH", projectPath, map[string]bool{"archived": false}, 200)
	call[any](h, "viewer", "DELETE", itemPath, nil, 204)
	call[any](h, "viewer", "DELETE", itemPath, nil, 404)
	call[any](h, "viewer", "PATCH", itemPath, map[string]string{"name": "Missing"}, 404)
	require.Equal(t, []domain.Milestone{alpha, later}, list())
}

func TestMilestoneIssueChanges(t *testing.T) {
	h := newHarness(t)
	first := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "First"}, 201)
	second := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "Second"}, 201)
	path := "/projects/" + first.ID + "/milestones"
	a := call[domain.Milestone](h, "viewer", "POST", path, map[string]string{"name": "Pilot"}, 201)
	b := call[domain.Milestone](h, "viewer", "POST", "/projects/"+second.ID+"/milestones", map[string]string{"name": "Pilot"}, 201)
	call[any](h, "viewer", "PATCH", path+"/"+b.ID, map[string]string{"name": "Wrong project"}, 404)
	call[any](h, "viewer", "DELETE", path+"/"+b.ID, nil, 404)
	team := call[domain.Team](h, "viewer", "POST", "/teams", map[string]string{"name": "Support"}, 201)
	issue := call[domain.Issue](h, "viewer", "POST", "/issues", map[string]any{
		"title": "Guide", "type": "task", "projectId": first.ID, "teamId": team.ID, "milestoneId": nil,
	}, 201)
	issuePath := "/issues/" + issue.ID
	before := call[map[string]any](h, "reader", "GET", issuePath, nil, 200)
	require.Contains(t, before, "milestoneId")
	require.Nil(t, before["milestoneId"])
	call[any](h, "viewer", "POST", "/issues", map[string]string{"title": "No project", "type": "task", "milestoneId": a.ID}, 400)
	for _, id := range []string{b.ID, "01ARZ3NDEKTSV4RRFFQ69G5FAV", "none", ""} {
		body := call[struct {
			Issues []domain.FieldError `json:"issues"`
		}](h, "viewer", "POST", "/issues", map[string]string{"title": "Invalid", "type": "task", "projectId": first.ID, "milestoneId": id}, 400)
		require.Len(t, body.Issues, 1)
		require.Equal(t, "milestoneId", body.Issues[0].Path)
		call[any](h, "viewer", "PATCH", issuePath, map[string]string{"milestoneId": id}, 400)
	}
	patch := func(input map[string]any) domain.Issue {
		return call[domain.Issue](h, "editor", "PATCH", issuePath, input, 200)
	}
	assigned := patch(map[string]any{"milestoneId": a.ID, "expectedUpdatedAt": issue.UpdatedAt})
	require.Equal(t, &a.ID, assigned.MilestoneID)
	require.Equal(t, &team.ID, assigned.TeamID)
	call[any](h, "viewer", "DELETE", path+"/"+a.ID, nil, 409)
	call[any](h, "viewer", "PATCH", issuePath, map[string]any{"milestoneId": nil, "expectedUpdatedAt": issue.UpdatedAt}, 409)
	for _, project := range []any{nil, second.ID} {
		call[any](h, "viewer", "PATCH", issuePath, map[string]any{"projectId": project, "milestoneId": a.ID, "teamId": nil}, 400)
	}
	require.Equal(t, assigned, call[domain.Issue](h, "reader", "GET", issuePath, nil, 200))
	assigned = patch(map[string]any{"teamId": nil, "projectId": first.ID})
	require.Nil(t, assigned.TeamID)
	require.Equal(t, &a.ID, assigned.MilestoneID)
	moved := patch(map[string]any{"projectId": second.ID, "milestoneId": b.ID})
	require.Equal(t, &second.ID, moved.ProjectID)
	require.Equal(t, &b.ID, moved.MilestoneID)
	require.Nil(t, moved.TeamID)
	moved = patch(map[string]any{"projectId": first.ID})
	require.Nil(t, moved.MilestoneID)
	patch(map[string]any{"milestoneId": a.ID})
	call[domain.Project](h, "admin", "PATCH", "/projects/"+first.ID, map[string]bool{"archived": true}, 200)
	kept := patch(map[string]any{"title": "Change unrelated work", "milestoneId": a.ID})
	require.Equal(t, &a.ID, kept.MilestoneID)
	cleared := patch(map[string]any{"milestoneId": nil})
	require.Nil(t, cleared.MilestoneID)
	require.Equal(t, &first.ID, cleared.ProjectID)
	call[any](h, "viewer", "PATCH", issuePath, map[string]string{"milestoneId": a.ID}, 400)
	var changes [][2]any
	for _, entry := range call[items[domain.TimelineItem]](h, "reader", "GET", issuePath+"/timeline", nil, 200).Items {
		if activity := entry.Activity; activity != nil && activity.Field == "milestone" {
			require.Equal(t, "editor", activity.Actor.Sub)
			changes = append(changes, [2]any{activity.From, activity.To})
		}
	}
	require.Equal(t, [][2]any{{nil, a.ID}, {a.ID, b.ID}, {b.ID, nil}, {nil, a.ID}, {a.ID, nil}}, changes)
}

func TestMilestoneFiltersAndViews(t *testing.T) {
	h := newHarness(t)
	project := call[domain.Project](h, "owner", "POST", "/projects", map[string]string{"name": "Website"}, 201)
	path := "/projects/" + project.ID + "/milestones"
	a := call[domain.Milestone](h, "owner", "POST", path, map[string]string{"name": "Alpha"}, 201)
	b := call[domain.Milestone](h, "owner", "POST", path, map[string]string{"name": "Beta"}, 201)
	epic := call[domain.Issue](h, "owner", "POST", "/issues", map[string]string{
		"title": "Redesign", "type": "epic", "projectId": project.ID, "milestoneId": b.ID,
	}, 201)
	assigned := call[domain.Issue](h, "owner", "POST", "/issues", map[string]string{
		"title": "Header", "type": "task", "projectId": project.ID, "milestoneId": a.ID, "parentId": epic.ID, "estimate": "S",
	}, 201)
	unassigned := call[domain.Issue](h, "owner", "POST", "/issues", map[string]string{
		"title": "Footer", "type": "task", "projectId": project.ID, "parentId": epic.ID, "estimate": "M",
	}, 201)
	require.Nil(t, unassigned.MilestoneID, "children do not inherit a milestone")
	call[domain.Issue](h, "owner", "POST", "/issues", map[string]string{
		"title": "Separate work", "type": "task", "projectId": project.ID, "milestoneId": b.ID, "parentId": epic.ID, "estimate": "XL",
	}, 201)
	call[domain.Issue](h, "owner", "POST", "/issues", map[string]string{"title": "Outside", "type": "task"}, 201)
	filter := domain.Filter{Project: []string{project.ID}, Milestone: []string{a.ID, "none"}}
	view := call[domain.View](h, "owner", "POST", "/views", map[string]any{"name": "Launch work", "groupBy": "epic", "filter": filter}, 201)
	views := call[items[domain.View]](h, "owner", "GET", "/views", nil, 200).Items
	require.Len(t, views, 1)
	require.Equal(t, filter, views[0].Filter)
	raw, err := json.Marshal(views[0].Filter)
	require.NoError(t, err)
	q := url.QueryEscape(string(raw))
	page := call[store.Page](h, "owner", "GET", "/issues?sort=number&filter="+q, nil, 200)
	require.Len(t, page.Items, 2)
	require.Equal(t, assigned.ID, page.Items[0].ID)
	require.Equal(t, &a.ID, page.Items[0].MilestoneID)
	require.Equal(t, unassigned.ID, page.Items[1].ID)
	require.Nil(t, page.Items[1].MilestoneID)
	groups := call[items[domain.IssueGroupSummary]](h, "owner", "GET", "/issue-groups?groupBy=epic&filter="+q, nil, 200).Items
	require.Len(t, groups, 1)
	require.Equal(t, 2, groups[0].Count)
	require.Equal(t, domain.Progress{Total: 2, Points: domain.ProgressPoints{Total: 5}}, groups[0].Progress)
	require.NotNil(t, groups[0].Header)
	require.Equal(t, &b.ID, groups[0].Header.MilestoneID)
	filter.Milestone = []string{a.ID}
	updated := call[domain.View](h, "owner", "PATCH", "/views/"+view.ID, map[string]any{"filter": filter}, 200)
	require.Equal(t, filter, updated.Filter)
	for _, value := range []any{nil, "none", []any{nil}, []string{"me"}, []string{""}} {
		invalid := map[string]any{"milestone": value}
		data, err := json.Marshal(invalid)
		require.NoError(t, err)
		query := url.QueryEscape(string(data))
		call[any](h, "owner", "GET", "/issues?filter="+query, nil, 400)
		call[any](h, "owner", "GET", "/issue-groups?groupBy=status&filter="+query, nil, 400)
		call[any](h, "owner", "PATCH", "/views/"+view.ID, map[string]any{"filter": invalid}, 400)
	}
}
