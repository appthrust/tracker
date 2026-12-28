package domain

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestValidateProject(t *testing.T) {
	for _, tc := range []struct {
		name, description, color string
		valid                    bool
	}{
		{"Dashboard", "", "blue", true},
		{strings.Repeat("あ", 60), strings.Repeat("x", 4096), "gray", true},
		{"", "", "blue", false}, {"   ", "", "blue", false},
		{strings.Repeat("あ", 61), "", "blue", false},
		{"Dashboard", strings.Repeat("x", 4097), "blue", false},
		{"Dashboard", strings.Repeat("あ", 1366), "blue", false},
		{"Dashboard", "\xff", "blue", false},
		{"Dashboard", "", "unknown", false},
	} {
		require.Equal(t, tc.valid, ValidateProject(Project{Name: tc.name, Description: tc.description, Color: tc.color}) == nil, "%+v", tc)
	}
	for _, color := range Colors {
		require.NoError(t, ValidateProject(Project{Name: "Project", Color: color}))
	}
}

func TestValidateProjectDelivery(t *testing.T) {
	project := Project{Name: "Launch", Color: "blue", Outcome: strings.Repeat("あ", 341) + "!"}
	require.NoError(t, ValidateProject(project))
	for _, outcome := range []string{project.Outcome + "!", "\xff", "text\x00"} {
		invalid := project
		invalid.Outcome = outcome
		require.Error(t, ValidateProject(invalid))
	}
	for _, date := range []string{"0001-01-01", "2000-02-29", "2024-02-29", "9999-12-31"} {
		project.StartDate, project.TargetDate = &date, &date
		require.NoError(t, ValidateProject(project), date)
	}
	for _, date := range []string{
		"", "0000-01-01", "10000-01-01", "1900-02-29", "2025-02-29", "2026-04-31", "2026-13-01",
		"2026-1-01", "2026-01-1", "2026-01-01T00:00:00Z", " 2026-01-01",
	} {
		project.StartDate, project.TargetDate = &date, nil
		require.Error(t, ValidateProject(project), "start date %q", date)
		project.StartDate, project.TargetDate = nil, &date
		require.Error(t, ValidateProject(project), "target date %q", date)
	}
	project.StartDate, project.TargetDate = new("2028-03-01"), new("2028-02-29")
	require.Error(t, ValidateProject(project))
	project.StartDate, project.TargetDate = project.TargetDate, project.StartDate
	require.NoError(t, ValidateProject(project))
	project.StartDate, project.TargetDate = nil, nil
	for _, phase := range []string{"planned", "active", "completed"} {
		project.Phase = &phase
		require.NoError(t, ValidateProject(project), phase)
	}
	for _, phase := range []string{"", "archived", "Active", "completed "} {
		project.Phase = &phase
		require.Error(t, ValidateProject(project), phase)
	}
}

func TestProjectPermissions(t *testing.T) {
	for _, role := range []string{"Viewer", "Editor", "Admin"} {
		for _, action := range []Action{CreateProject, EditProject, ArchiveProject, DeleteProject} {
			want := action == CreateProject || action == EditProject || role == "Admin"
			require.Equal(t, want, Can(Actor{Person: Person{Sub: "user"}, Role: role}, action, Target{}), "%s %s", role, action)
			require.False(t, Can(Actor{Role: role}, action, Target{}))
		}
	}
}

func TestProjectFilter(t *testing.T) {
	for _, tc := range []struct {
		values []string
		valid  bool
	}{
		{nil, true}, {[]string{}, true}, {[]string{"none"}, true},
		{[]string{"01ARZ3NDEKTSV4RRFFQ69G5FAV", "none"}, true},
		{[]string{"bad"}, false}, {[]string{""}, false}, {[]string{"me"}, false},
	} {
		require.Equal(t, tc.valid, ValidateFilter(Filter{Project: tc.values}) == nil, "%v", tc.values)
	}
}
