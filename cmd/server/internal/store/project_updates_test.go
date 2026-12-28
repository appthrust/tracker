package store

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/appserver-go/appserver/pgstore/testutil"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/lib/pq"
	"github.com/oklog/ulid/v2"
	"github.com/stretchr/testify/require"
)

func TestProjectCoordinationProgressAndAuthors(t *testing.T) {
	db, admin, agent, _ := collaborationFixture(t)
	require.NoError(t, db.InWorkspace(t.Context(), "agents", true, func(tx *Tx) error {
		teams := make([]string, 51)
		for i := range teams {
			teams[i] = ulid.Make().String()
		}
		require.NoError(t, tx.Exec(`INSERT INTO tracker_team (workspace_id,id,name,creator_sub)
			SELECT $1,id,id,$2 FROM unnest($3::text[]) AS t(id)`, tx.WorkspaceID, admin.Sub, pq.Array(teams)))
		var fieldErr *domain.FieldError
		_, err := tx.CreateProject(ProjectCreate{Name: "Launch", TeamIDs: teams}, admin)
		require.ErrorAs(t, err, &fieldErr)
		require.Equal(t, "teamIds", fieldErr.Path)
		_, err = tx.CreateProject(ProjectCreate{Name: "Launch", LeadSub: &agent.Sub}, admin)
		require.ErrorAs(t, err, &fieldErr)
		require.Equal(t, "leadSub", fieldErr.Path)
		project, err := tx.CreateProject(ProjectCreate{Name: "Launch", TeamIDs: teams[:50], LeadSub: &admin.Sub, LeadName: &admin.Name}, admin)
		require.NoError(t, err)
		require.Len(t, project.TeamIDs, 50)
		require.True(t, slices.IsSorted(project.TeamIDs))
		_, err = tx.PatchProject(project.ID, ProjectPatch{TeamIDs: teams}, admin)
		require.ErrorAs(t, err, &fieldErr)
		_, err = tx.PatchProject(project.ID, ProjectPatch{LeadSub: field(agent.Sub)}, admin)
		require.ErrorAs(t, err, &fieldErr)
		statuses, err := tx.Statuses()
		require.NoError(t, err)
		for _, status := range []int{2, 4, 5} {
			_, err := tx.CreateIssue(IssueCreate{Title: "Task", Type: "task", ProjectID: &project.ID,
				StatusID: statuses[status].ID, Estimate: new("M")}, admin.Person, nil)
			require.NoError(t, err)
		}
		input := ProjectUpdateCreate{Health: "on_track", Body: "Launched"}
		_, err = tx.PostProjectUpdate(project.ID, input, domain.Actor{})
		var denied *httpx.Error
		require.ErrorAs(t, err, &denied)
		require.Equal(t, 403, denied.Status)
		admin.Email = "private@example.test"
		first, err := tx.PostProjectUpdate(project.ID, input, admin)
		require.NoError(t, err)
		require.Empty(t, first.Author.Email)
		last, err := tx.PostProjectUpdate(project.ID, ProjectUpdateCreate{Health: "at_risk", Body: "Check the logs"}, agent)
		require.NoError(t, err)
		require.Equal(t, agent.Person, last.Author)
		page, err := tx.ProjectUpdates(project.ID, "", 20)
		require.NoError(t, err)
		require.Equal(t, []domain.ProjectUpdate{last, first}, page.Items)
		got, err := tx.Project(project.ID)
		require.NoError(t, err)
		require.Equal(t, project.Lead, got.Lead)
		require.Equal(t, project.TeamIDs, got.TeamIDs)
		require.Equal(t, 3, got.IssueCount)
		require.Equal(t, 1, got.OpenIssueCount)
		require.Equal(t, domain.Progress{Total: 2, Completed: 1, Points: domain.ProgressPoints{Total: 6, Completed: 3}}, got.Progress)
		require.Equal(t, &last.Health, got.Health)
		require.Equal(t, &last.CreatedAt, got.LastUpdateAt)
		list, err := tx.Projects(false)
		require.NoError(t, err)
		require.Equal(t, []domain.Project{got}, list)
		return nil
	}))
}

func TestProjectConcurrentEditsAndUpdateCursor(t *testing.T) {
	db, _ := testutil.Database(t, Open)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	require.NoError(t, db.EnsureWorkspace(ctx, "launch"))
	at := time.Date(2026, 12, 12, 14, 0, 0, 123456789, time.FixedZone("JST", 9*60*60))
	db.Now = func() time.Time { return at }
	actor := domain.Actor{Person: domain.Person{Sub: "alex", Name: "Alex"}, Role: "Viewer"}
	var project domain.Project
	var team domain.Team
	require.NoError(t, db.InWorkspace(ctx, "launch", true, func(tx *Tx) error {
		var err error
		team, err = tx.CreateTeam(TeamCreate{Name: "Support"}, actor)
		if err != nil {
			return err
		}
		project, err = tx.CreateProject(ProjectCreate{Name: "Launch"}, actor)
		return err
	}))
	patches := []ProjectPatch{
		{LeadSub: field(actor.Sub), LeadName: &actor.Name}, {TeamIDs: []string{team.ID}}, {Outcome: new("No setup")},
	}
	// All reports share one PostgreSQL timestamp. Commit order must not cost
	// unrelated PATCH fields, and ties must be cut by ID, not offset.
	reports := make([]domain.ProjectUpdate, 7)
	start := make(chan struct{})
	results := make(chan error, len(patches)+len(reports))
	for i := range cap(results) {
		go func() {
			<-start
			results <- db.InWorkspace(ctx, "launch", true, func(tx *Tx) error {
				if i < len(patches) {
					_, err := tx.PatchProject(project.ID, patches[i], actor)
					return err
				}
				var err error
				reports[i-len(patches)], err = tx.PostProjectUpdate(project.ID, ProjectUpdateCreate{
					Health: []string{"at_risk", "off_track"}[i%2], Body: fmt.Sprintf("Report %d", i),
				}, actor)
				return err
			})
		}()
	}
	close(start)
	for range cap(results) {
		require.NoError(t, <-results)
	}
	slices.SortFunc(reports, func(a, b domain.ProjectUpdate) int { return strings.Compare(b.ID, a.ID) })
	require.Equal(t, at.UTC().Truncate(time.Microsecond), reports[0].CreatedAt)
	at = at.Add(time.Minute)
	require.NoError(t, db.InWorkspace(ctx, "launch", true, func(tx *Tx) error {
		got, err := tx.Project(project.ID)
		require.NoError(t, err)
		require.Equal(t, &actor.Person, got.Lead)
		require.Equal(t, []string{team.ID}, got.TeamIDs)
		require.Equal(t, "No setup", got.Outcome)
		require.Equal(t, &reports[0].Health, got.Health)
		require.Equal(t, &reports[0].CreatedAt, got.LastUpdateAt)
		page, err := tx.ProjectUpdates(project.ID, "", 2)
		require.NoError(t, err)
		require.Equal(t, reports[:2], page.Items)
		newest, err := tx.PostProjectUpdate(project.ID, ProjectUpdateCreate{Health: "on_track", Body: "Resolved"}, actor)
		require.NoError(t, err)
		for offset := 2; offset < len(reports); offset += 2 {
			require.NotNil(t, page.NextCursor)
			page, err = tx.ProjectUpdates(project.ID, *page.NextCursor, 2)
			require.NoError(t, err)
			require.Equal(t, reports[offset:min(offset+2, len(reports))], page.Items)
		}
		require.Nil(t, page.NextCursor)
		head, err := tx.ProjectUpdates(project.ID, "", 1)
		require.NoError(t, err)
		require.Equal(t, []domain.ProjectUpdate{newest}, head.Items)
		updated, err := tx.PatchProject(project.ID, ProjectPatch{Phase: field("completed")}, actor)
		require.NoError(t, err)
		require.Equal(t, &newest.Health, updated.Health)
		require.Equal(t, &newest.CreatedAt, updated.LastUpdateAt)
		return nil
	}))
}
