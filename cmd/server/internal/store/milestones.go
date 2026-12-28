package store

import (
	"strings"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/oklog/ulid/v2"
)

type MilestoneCreate struct {
	Name        string  `json:"name"`
	Description string  `json:"description"`
	TargetDate  *string `json:"targetDate"`
}

type MilestonePatch struct {
	Name        *string       `json:"name"`
	Description *string       `json:"description"`
	TargetDate  Field[string] `json:"targetDate"`
}

const milestoneSelect = `SELECT m.id,m.project_id,m.name,m.description,to_char(m.target_date,'YYYY-MM-DD'),count(d.id),
	count(*) FILTER (WHERE ` + projectWorkSQL + `),count(*) FILTER (WHERE ` + projectDoneSQL + `),
	coalesce(sum(` + pointsSQL + `) FILTER (WHERE ` + projectWorkSQL + `),0),
	coalesce(sum(` + pointsSQL + `) FILTER (WHERE ` + projectDoneSQL + `),0)
	FROM tracker_milestone m
	LEFT JOIN tracker_issue d ON d.workspace_id=m.workspace_id AND d.project_id=m.project_id AND d.milestone_id=m.id AND d.deleted_at IS NULL
	LEFT JOIN tracker_status s ON s.workspace_id=d.workspace_id AND s.id=d.status_id
	WHERE m.workspace_id=$1 AND m.project_id=$2 `
const milestoneGroup = ` GROUP BY m.workspace_id,m.project_id,m.id `

func scanMilestone(row scanner) (domain.Milestone, error) {
	var item domain.Milestone
	err := row.Scan(&item.ID, &item.ProjectID, &item.Name, &item.Description, &item.TargetDate, &item.IssueCount,
		&item.Progress.Total, &item.Progress.Completed, &item.Progress.Points.Total, &item.Progress.Points.Completed)
	return item, err
}

func (t *Tx) Milestones(projectID string) ([]domain.Milestone, error) {
	if _, err := t.projectArchived(projectID); err != nil {
		return nil, err
	}
	rows, err := t.SQL.QueryContext(t.Context, milestoneSelect+milestoneGroup+`ORDER BY m.target_date NULLS LAST,m.name,m.id`, t.WorkspaceID, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []domain.Milestone{}
	for rows.Next() {
		item, err := scanMilestone(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (t *Tx) canEditMilestones(projectID string, actor domain.Actor) error {
	if !domain.Can(actor, domain.EditProject, domain.Target{}) {
		return httpx.Forbidden()
	}
	archived, err := t.projectArchived(projectID)
	if err != nil {
		return err
	}
	if archived {
		return httpx.Conflict("Cannot change milestones on an archived project")
	}
	return nil
}

func (t *Tx) CreateMilestone(projectID string, input MilestoneCreate, actor domain.Actor) (domain.Milestone, error) {
	if err := t.canEditMilestones(projectID, actor); err != nil {
		return domain.Milestone{}, err
	}
	item := domain.Milestone{
		ID: ulid.Make().String(), ProjectID: projectID, Name: strings.TrimSpace(input.Name),
		Description: input.Description, TargetDate: input.TargetDate,
	}
	if err := domain.ValidateMilestone(item); err != nil {
		return item, err
	}
	err := t.Exec(`INSERT INTO tracker_milestone (workspace_id,project_id,id,name,description,target_date) VALUES ($1,$2,$3,$4,$5,$6)`,
		t.WorkspaceID, projectID, item.ID, item.Name, item.Description, item.TargetDate)
	return item, err
}

func (t *Tx) PatchMilestone(projectID, id string, input MilestonePatch, actor domain.Actor) (domain.Milestone, error) {
	if err := t.canEditMilestones(projectID, actor); err != nil {
		return domain.Milestone{}, err
	}
	item, err := scanMilestone(t.SQL.QueryRowContext(t.Context, milestoneSelect+`AND m.id=$3`+milestoneGroup, t.WorkspaceID, projectID, id))
	if err != nil {
		return item, err
	}
	if input.Name != nil {
		item.Name = strings.TrimSpace(*input.Name)
	}
	if input.Description != nil {
		item.Description = *input.Description
	}
	if input.TargetDate.Present {
		item.TargetDate = input.TargetDate.Value
	}
	if err := domain.ValidateMilestone(item); err != nil {
		return item, err
	}
	err = t.Exec(`UPDATE tracker_milestone SET name=$4,description=$5,target_date=$6 WHERE workspace_id=$1 AND project_id=$2 AND id=$3`,
		t.WorkspaceID, projectID, id, item.Name, item.Description, item.TargetDate)
	return item, err
}

func (t *Tx) DeleteMilestone(projectID, id string, actor domain.Actor) error {
	if err := t.canEditMilestones(projectID, actor); err != nil {
		return err
	}
	// InWorkspace serializes assignments with deletion. Any live reference
	// blocks deletion, including containers and canceled work outside progress.
	var inUse bool
	err := t.SQL.QueryRowContext(t.Context, `SELECT EXISTS (
		SELECT 1 FROM tracker_issue WHERE workspace_id=$1 AND project_id=$2 AND milestone_id=$3 AND deleted_at IS NULL
	) FROM tracker_milestone WHERE workspace_id=$1 AND project_id=$2 AND id=$3`, t.WorkspaceID, projectID, id).Scan(&inUse)
	if err != nil {
		return err
	}
	if inUse {
		return httpx.Conflict("Milestone has issues; move or clear them first")
	}
	if err := t.Exec(`UPDATE tracker_issue SET milestone_id=NULL WHERE workspace_id=$1 AND project_id=$2 AND milestone_id=$3 AND deleted_at IS NOT NULL`, t.WorkspaceID, projectID, id); err != nil {
		return err
	}
	return t.Exec(`DELETE FROM tracker_milestone WHERE workspace_id=$1 AND project_id=$2 AND id=$3`, t.WorkspaceID, projectID, id)
}

func (t *Tx) validateMilestoneAssignment(projectID, id *string) error {
	if id == nil {
		return nil
	}
	var active bool
	if projectID != nil && domain.ValidID(*id) {
		err := t.SQL.QueryRowContext(t.Context, `SELECT EXISTS (
			SELECT 1 FROM tracker_milestone m JOIN tracker_project p ON p.workspace_id=m.workspace_id AND p.id=m.project_id
			WHERE m.workspace_id=$1 AND m.project_id=$2 AND m.id=$3 AND p.archived_at IS NULL
		)`, t.WorkspaceID, *projectID, *id).Scan(&active)
		if err != nil {
			return err
		}
	}
	if !active {
		return &domain.FieldError{Path: "milestoneId", Message: "Milestone must belong to the issue's active project"}
	}
	return nil
}
