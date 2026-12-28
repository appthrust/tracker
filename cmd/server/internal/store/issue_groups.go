package store

import "github.com/appthrust/tracker/cmd/server/internal/domain"

// IssueGroups aggregates the same matches as ListIssues before fetching any
// summaries. Headers are matches in their own right, but never count as rows.
func (t *Tx) IssueGroups(filter domain.Filter, groupBy, subject string) ([]domain.IssueGroupSummary, error) {
	var key string
	isRow, isWork := "true", "true"
	switch groupBy {
	case "epic", "story":
		key = "CASE WHEN i.type='" + groupBy + "' THEN i.id ELSE " + groupBy + ".header_id END"
		isRow = "i.type<>'" + groupBy + "'"
		isWork = "i.type NOT IN ('epic','story')"
	case "sprint":
		key = "i.sprint_id"
	case "status":
		key = "i.status_id"
	default:
		return nil, &domain.FieldError{Path: "groupBy", Message: "Group by must be epic, story, sprint, or status"}
	}
	q, err := t.issueQuery(filter, subject, groupBy)
	if err != nil {
		return nil, err
	}
	if groupBy == "story" {
		q.clauses = append(q.clauses, "i.type<>'epic'")
	}
	// Each result is one status bucket, including a zero-sized bucket for a
	// header that matched without any of its children. Only progress excludes
	// canceled items; the row count and status breakdown include them.
	query := `SELECT coalesce(d.group_id,'none'),d.status_id,d.category,
		count(*) FILTER (WHERE d.is_row),count(*) FILTER (WHERE d.is_work),
		coalesce(sum(` + pointsSQL + `) FILTER (WHERE d.is_work),0)
		FROM (SELECT ` + key + ` AS group_id,i.status_id,s.category,i.estimate,
			` + isRow + ` AS is_row,` + isWork + ` AS is_work` + q.fromWhere() + `) d
		GROUP BY d.group_id,d.status_id,d.category ORDER BY d.group_id`
	rows, err := t.SQL.QueryContext(t.Context, query, q.args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	groups := map[string]*domain.IssueGroupSummary{}
	var ids []string
	for rows.Next() {
		var id, status, category string
		var count, work, points int
		if err := rows.Scan(&id, &status, &category, &count, &work, &points); err != nil {
			return nil, err
		}
		group := groups[id]
		if group == nil {
			group = &domain.IssueGroupSummary{Key: id, ByStatus: map[string]int{}}
			groups[id] = group
			if id != "none" {
				ids = append(ids, id)
			}
		}
		if count > 0 {
			group.Count += count
			group.ByStatus[status] = count
		}
		if category != "canceled" {
			group.Progress.Total += work
			group.Progress.Points.Total += points
		}
		if category == "completed" {
			group.Progress.Completed += work
			group.Progress.Points.Completed += points
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	items := make([]domain.IssueGroupSummary, 0, len(groups))
	if groupBy == "epic" || groupBy == "story" {
		// A matching descendant can belong to a header outside the project or
		// filter. Restrict the header read to this workspace, not the filter.
		headers, err := t.issueSummaries(ids, "i.number")
		if err != nil {
			return nil, err
		}
		for i := range headers {
			group := groups[headers[i].ID]
			group.Header = &headers[i]
			items = append(items, *group)
		}
	} else {
		for _, id := range ids {
			items = append(items, *groups[id])
		}
	}
	if none := groups["none"]; none != nil {
		items = append(items, *none)
	}
	return items, nil
}
