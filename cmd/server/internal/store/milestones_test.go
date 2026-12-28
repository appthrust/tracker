package store

import (
	"database/sql"
	"testing"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/appserver-go/appserver/pgstore"
	"github.com/appthrust/appserver-go/appserver/pgstore/testutil"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/oklog/ulid/v2"
	"github.com/stretchr/testify/require"
)

func TestMilestoneProgressAndDeletion(t *testing.T) {
	db, _ := testutil.Database(t, Open)
	require.NoError(t, db.EnsureWorkspace(t.Context(), "launch"))
	actor := domain.Actor{Person: domain.Person{Sub: "alex", Name: "Alex"}, Role: "Admin"}
	require.NoError(t, db.InWorkspace(t.Context(), "launch", true, func(tx *Tx) error {
		project, err := tx.CreateProject(ProjectCreate{Name: "Launch"}, actor)
		require.NoError(t, err)
		stage, err := tx.CreateMilestone(project.ID, MilestoneCreate{Name: "Pilot"}, actor)
		require.NoError(t, err)
		statuses, err := tx.Statuses()
		require.NoError(t, err)
		create := func(kind string, parent, milestone *string, status int, estimate *string) domain.Issue {
			t.Helper()
			issue, err := tx.CreateIssue(IssueCreate{
				Title: kind, Type: kind, StatusID: statuses[status].ID, Estimate: estimate,
				ProjectID: &project.ID, MilestoneID: milestone, ParentID: parent,
			}, actor.Person, nil)
			require.NoError(t, err)
			return issue
		}
		epic := create("epic", nil, &stage.ID, 2, nil)
		story := create("story", &epic.ID, &stage.ID, 4, new("XL"))
		outside := create("task", &story.ID, nil, 4, new("XL"))
		done := create("feature", nil, &stage.ID, 4, new("L"))
		active := create("task", &story.ID, &stage.ID, 2, new("M"))
		unestimated := create("task", nil, &stage.ID, 0, nil)
		canceled := create("task", nil, &stage.ID, 5, new("XL"))
		deleted := create("task", nil, &stage.ID, 4, new("XL"))
		require.NoError(t, tx.DeleteIssue(deleted.ID, actor))
		stage, err = tx.PatchMilestone(project.ID, stage.ID, MilestonePatch{TargetDate: field("9999-12-31")}, actor)
		require.NoError(t, err)
		require.Equal(t, 6, stage.IssueCount)
		require.Equal(t, domain.Progress{Total: 3, Completed: 1, Points: domain.ProgressPoints{Total: 8, Completed: 5}}, stage.Progress)
		list, err := tx.Milestones(project.ID)
		require.NoError(t, err)
		require.Equal(t, []domain.Milestone{stage}, list)
		_, err = tx.PatchIssue(active.ID, IssuePatch{StatusID: field(statuses[4].ID), Estimate: field("XS")}, actor, nil)
		require.NoError(t, err)
		list, err = tx.Milestones(project.ID)
		require.NoError(t, err)
		require.Equal(t, domain.Progress{Total: 3, Completed: 2, Points: domain.ProgressPoints{Total: 6, Completed: 6}}, list[0].Progress)

		for _, issue := range []domain.Issue{active, outside, done, unestimated, story, epic} {
			require.NoError(t, tx.DeleteIssue(issue.ID, actor))
		}
		list, err = tx.Milestones(project.ID)
		require.NoError(t, err)
		require.Equal(t, 1, list[0].IssueCount)
		require.Zero(t, list[0].Progress)
		var conflict *httpx.Error
		require.ErrorAs(t, tx.DeleteMilestone(project.ID, stage.ID, actor), &conflict)
		require.Equal(t, 409, conflict.Status, "a canceled issue still owns its assignment")
		require.NoError(t, tx.DeleteIssue(canceled.ID, actor))
		require.ErrorAs(t, tx.DeleteProject(project.ID, actor), &conflict)
		require.Equal(t, 409, conflict.Status, "an empty milestone still belongs to the project")
		require.NoError(t, tx.DeleteMilestone(project.ID, stage.ID, actor))
		var oldProject, oldMilestone *string
		require.NoError(t, tx.SQL.QueryRowContext(t.Context(), `SELECT project_id,milestone_id FROM tracker_issue WHERE id=$1 AND deleted_at IS NOT NULL`, canceled.ID).Scan(&oldProject, &oldMilestone))
		require.Equal(t, &project.ID, oldProject)
		require.Nil(t, oldMilestone)
		return tx.DeleteProject(project.ID, actor)
	}))
}

func TestMilestoneWorkspaceIsolation(t *testing.T) {
	db, _ := testutil.Database(t, Open)
	actor := domain.Actor{Person: domain.Person{Sub: "alex", Name: "Alex"}}
	var foreign domain.Project
	var stage domain.Milestone
	require.NoError(t, db.EnsureWorkspace(t.Context(), "foreign"))
	require.NoError(t, db.InWorkspace(t.Context(), "foreign", true, func(tx *Tx) error {
		var err error
		foreign, err = tx.CreateProject(ProjectCreate{Name: "Site"}, actor)
		require.NoError(t, err)
		stage, err = tx.CreateMilestone(foreign.ID, MilestoneCreate{Name: "Pilot"}, actor)
		require.NoError(t, err)
		_, err = tx.CreateIssue(IssueCreate{Title: "Private work", Type: "task", ProjectID: &foreign.ID, MilestoneID: &stage.ID}, actor.Person, nil)
		return err
	}))
	require.NoError(t, db.EnsureWorkspace(t.Context(), "local"))
	require.NoError(t, db.InWorkspace(t.Context(), "local", true, func(tx *Tx) error {
		_, err := tx.Milestones(foreign.ID)
		require.ErrorIs(t, err, sql.ErrNoRows)
		_, err = tx.CreateMilestone(foreign.ID, MilestoneCreate{Name: "Foreign"}, actor)
		require.ErrorIs(t, err, sql.ErrNoRows)
		_, err = tx.PatchMilestone(foreign.ID, stage.ID, MilestonePatch{Name: new("Foreign")}, actor)
		require.ErrorIs(t, err, sql.ErrNoRows)
		require.ErrorIs(t, tx.DeleteMilestone(foreign.ID, stage.ID, actor), sql.ErrNoRows)
		local, err := tx.CreateProject(ProjectCreate{Name: "Site"}, actor)
		require.NoError(t, err)
		own, err := tx.CreateMilestone(local.ID, MilestoneCreate{Name: "Pilot"}, actor)
		require.NoError(t, err)
		issue, err := tx.CreateIssue(IssueCreate{Title: "Local work", Type: "task", ProjectID: &local.ID, MilestoneID: &own.ID}, actor.Person, nil)
		require.NoError(t, err)
		_, err = tx.PatchIssue(issue.ID, IssuePatch{MilestoneID: field(stage.ID)}, actor, nil)
		var invalid *domain.FieldError
		require.ErrorAs(t, err, &invalid)
		require.Equal(t, "milestoneId", invalid.Path)
		filter := domain.Filter{Milestone: []string{stage.ID}}
		page, err := tx.ListIssues(ListOptions{Filter: filter})
		require.NoError(t, err)
		require.Empty(t, page.Items)
		groups, err := tx.IssueGroups(filter, "status", actor.Sub)
		require.NoError(t, err)
		require.Empty(t, groups)

		// The database must reject mismatched triples even outside the issue API.
		for _, projectID := range []*string{nil, &local.ID, &foreign.ID} {
			err := tx.ResponseAttempt(func() error {
				return tx.Exec(`UPDATE tracker_issue SET project_id=$2,milestone_id=$3 WHERE id=$1`, issue.ID, projectID, stage.ID)
			})
			var failure *httpx.Error
			require.ErrorAs(t, err, &failure)
			require.Equal(t, 400, failure.Status)
		}
		moved, err := tx.PatchIssue(issue.ID, IssuePatch{ProjectID: Field[string]{Present: true}}, actor, nil)
		require.NoError(t, err)
		require.Nil(t, moved.ProjectID)
		require.Nil(t, moved.MilestoneID)
		return nil
	}))
}

func TestMilestoneConcurrentAssignmentAndDelete(t *testing.T) {
	db, _ := testutil.Database(t, Open)
	require.NoError(t, db.EnsureWorkspace(t.Context(), "race"))
	actor := domain.Actor{Person: domain.Person{Sub: "alex", Name: "Alex"}}
	var stage domain.Milestone
	var issue domain.Issue
	require.NoError(t, db.InWorkspace(t.Context(), "race", true, func(tx *Tx) error {
		project, err := tx.CreateProject(ProjectCreate{Name: "Launch"}, actor)
		require.NoError(t, err)
		stage, err = tx.CreateMilestone(project.ID, MilestoneCreate{Name: "Pilot"}, actor)
		require.NoError(t, err)
		issue, err = tx.CreateIssue(IssueCreate{Title: "Work", Type: "task", ProjectID: &project.ID}, actor.Person, nil)
		return err
	}))
	assignment := make(chan error, 1)
	go func() {
		assignment <- db.InWorkspace(t.Context(), "race", true, func(tx *Tx) error {
			_, err := tx.PatchIssue(issue.ID, IssuePatch{MilestoneID: field(stage.ID)}, actor, nil)
			return err
		})
	}()
	deleteErr := db.InWorkspace(t.Context(), "race", true, func(tx *Tx) error {
		return tx.DeleteMilestone(stage.ProjectID, stage.ID, actor)
	})
	assignErr := <-assignment
	require.NoError(t, db.InWorkspace(t.Context(), "race", false, func(tx *Tx) error {
		got, err := tx.Issue(issue.ID)
		require.NoError(t, err)
		list, err := tx.Milestones(stage.ProjectID)
		require.NoError(t, err)
		if deleteErr == nil {
			var invalid *domain.FieldError
			require.ErrorAs(t, assignErr, &invalid)
			require.Equal(t, "milestoneId", invalid.Path)
			require.Nil(t, got.MilestoneID)
			require.Empty(t, list)
		} else {
			require.NoError(t, assignErr)
			var conflict *httpx.Error
			require.ErrorAs(t, deleteErr, &conflict)
			require.Equal(t, 409, conflict.Status)
			require.Equal(t, &stage.ID, got.MilestoneID)
			require.Len(t, list, 1)
			require.Equal(t, 1, list[0].IssueCount)
		}
		return nil
	}))
}

func TestMilestoneMigration(t *testing.T) {
	old, dsn := projectDatabaseBefore(t, 21)
	projectID, issueID, statusID, teamID := ulid.Make().String(), ulid.Make().String(), ulid.Make().String(), ulid.Make().String()
	require.NoError(t, old.Do(t.Context(), true, func(tx *pgstore.Tx) error {
		require.NoError(t, tx.Exec(`INSERT INTO tracker_workspace (id,key,name,issue_seq) VALUES ('legacy','APT','Legacy',1)`))
		require.NoError(t, tx.Exec(`INSERT INTO tracker_project (workspace_id,id,name) VALUES ('legacy',$1,'Launch')`, projectID))
		require.NoError(t, tx.Exec(`INSERT INTO tracker_team (workspace_id,id,name,creator_sub) VALUES ('legacy',$1,'Product','alex')`, teamID))
		require.NoError(t, tx.Exec(`INSERT INTO tracker_status (id,workspace_id,name,category,position) VALUES ($1,'legacy','Done','completed',0)`, statusID))
		return tx.Exec(`INSERT INTO tracker_issue (id,workspace_id,number,title,type,status_id,reporter_sub,reporter_name,project_id,team_id)
			VALUES ($1,'legacy',1,'Existing work','task',$2,'alex','Alex',$3,$4)`, issueID, statusID, projectID, teamID)
	}))
	db, err := Open(t.Context(), dsn)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, db.InWorkspace(t.Context(), "legacy", false, func(tx *Tx) error {
		list, err := tx.Milestones(projectID)
		require.NoError(t, err)
		require.Empty(t, list)
		page, err := tx.ListIssues(ListOptions{Filter: domain.Filter{Milestone: []string{"none"}}})
		require.NoError(t, err)
		require.Len(t, page.Items, 1)
		issue := page.Items[0]
		require.Equal(t, issueID, issue.ID)
		require.Equal(t, &projectID, issue.ProjectID)
		require.Equal(t, &teamID, issue.TeamID)
		require.Nil(t, issue.MilestoneID)
		return nil
	}))
}
