package api

import (
	"testing"

	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/stretchr/testify/require"
)

func TestProjectTimelineMarkers(t *testing.T) {
	h := newHarness(t)
	call[any](h, "", "GET", "/project-timeline", nil, 401)
	markers := func() []map[string]string {
		t.Helper()
		return call[items[map[string]string]](h, "reader", "GET", "/project-timeline", nil, 200).Items
	}
	active := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "Launch", "targetDate": "2028-03-31"}, 201)
	path := "/projects/" + active.ID + "/milestones"
	call[domain.Milestone](h, "viewer", "POST", path, map[string]string{"name": "Unscheduled"}, 201)
	require.Equal(t, []map[string]string{}, markers())

	later := call[domain.Milestone](h, "viewer", "POST", path, map[string]string{
		"name": "Release", "description": "Longer notes", "targetDate": "2028-03-01",
	}, 201)
	other := call[domain.Project](h, "viewer", "POST", "/projects", map[string]string{"name": "Pilot"}, 201)
	otherPath := "/projects/" + other.ID
	earlier := call[domain.Milestone](h, "viewer", "POST", otherPath+"/milestones", map[string]string{"name": "Review", "targetDate": "2028-02-29"}, 201)
	archived := call[domain.Project](h, "admin", "PATCH", otherPath, map[string]bool{"archived": true}, 200)
	require.Nil(t, archived.StartDate)
	require.Nil(t, archived.TargetDate)
	want := []map[string]string{
		{"id": earlier.ID, "projectId": other.ID, "name": "Review", "targetDate": "2028-02-29"},
		{"id": later.ID, "projectId": active.ID, "name": "Release", "targetDate": "2028-03-01"},
	}
	require.Equal(t, want, markers())
	call[domain.Milestone](h, "viewer", "PATCH", path+"/"+later.ID, map[string]any{"targetDate": nil}, 200)
	require.Equal(t, want[:1], markers())
}
