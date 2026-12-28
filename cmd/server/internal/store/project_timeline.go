package store

import "github.com/appthrust/tracker/cmd/server/internal/domain"

// ProjectTimeline includes archived projects; the client chooses which rows to show.
func (t *Tx) ProjectTimeline() ([]domain.TimelineMarker, error) {
	rows, err := t.SQL.QueryContext(t.Context, `SELECT id,project_id,name,to_char(target_date,'YYYY-MM-DD')
		FROM tracker_milestone WHERE workspace_id=$1 AND target_date IS NOT NULL
		ORDER BY target_date,id`, t.WorkspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []domain.TimelineMarker{}
	for rows.Next() {
		var item domain.TimelineMarker
		if err := rows.Scan(&item.ID, &item.ProjectID, &item.Name, &item.TargetDate); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
