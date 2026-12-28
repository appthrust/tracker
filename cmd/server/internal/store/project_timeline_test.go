package store

import (
	"testing"

	"github.com/appthrust/appserver-go/appserver/pgstore"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/oklog/ulid/v2"
	"github.com/stretchr/testify/require"
)

func TestProjectTimelineMigrationAndIsolation(t *testing.T) {
	old, dsn := projectDatabaseBefore(t, 22)
	archived, active, foreign := ulid.Make().String(), ulid.Make().String(), ulid.Make().String()
	early, first, second := ulid.Make().String(), ulid.Make().String(), ulid.Make().String()
	if first > second {
		first, second = second, first
	}
	require.NoError(t, old.Do(t.Context(), true, func(tx *pgstore.Tx) error {
		require.NoError(t, tx.Exec(`INSERT INTO tracker_workspace (id,key,name) VALUES ('legacy','APT','Legacy'),('other','EXT','External')`))
		require.NoError(t, tx.Exec(`INSERT INTO tracker_project (workspace_id,id,name,archived_at,target_date,phase) VALUES
			('legacy',$1,'Launch',now(),'2028-02-29','completed'),
			('legacy',$2,'Next',NULL,NULL,NULL),
			('other',$3,'Launch',NULL,NULL,NULL)`, archived, active, foreign))
		// The two late markers oppose both insertion and name order.
		return tx.Exec(`INSERT INTO tracker_milestone (workspace_id,project_id,id,name,target_date) VALUES
			('legacy',$1,$4,'Alpha','9999-12-31'),
			('legacy',$1,$5,'Zulu','9999-12-31'),
			('legacy',$2,$6,'Early','0001-01-01'),
			('legacy',$2,$7,'Unscheduled',NULL),
			('other',$3,$8,'Private','2028-01-01')`, archived, active, foreign, second, first, early, ulid.Make().String(), ulid.Make().String())
	}))
	db, err := Open(t.Context(), dsn)
	require.NoError(t, err)
	t.Cleanup(func() { require.NoError(t, db.Close()) })
	require.NoError(t, db.InWorkspace(t.Context(), "legacy", false, func(tx *Tx) error {
		project, err := tx.Project(archived)
		require.NoError(t, err)
		require.True(t, project.Archived)
		require.Equal(t, new("completed"), project.Phase)
		require.Equal(t, new("2028-02-29"), project.TargetDate)
		require.Nil(t, project.StartDate)
		require.Zero(t, project.DocumentCount)
		undated, err := tx.Project(active)
		require.NoError(t, err)
		require.Nil(t, undated.StartDate)
		require.Nil(t, undated.TargetDate)
		markers, err := tx.ProjectTimeline()
		require.NoError(t, err)
		require.Equal(t, []domain.TimelineMarker{
			{ID: early, ProjectID: active, Name: "Early", TargetDate: "0001-01-01"},
			{ID: first, ProjectID: archived, Name: "Zulu", TargetDate: "9999-12-31"},
			{ID: second, ProjectID: archived, Name: "Alpha", TargetDate: "9999-12-31"},
		}, markers)
		return nil
	}))
}
