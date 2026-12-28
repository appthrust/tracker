package store

import (
	"database/sql"
	"errors"
	"slices"
	"strings"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/lib/pq"
	"github.com/oklog/ulid/v2"
)

type ProjectCreate struct {
	Name        string   `json:"name"`
	Description string   `json:"description"`
	Outcome     string   `json:"outcome"`
	StartDate   *string  `json:"startDate"`
	TargetDate  *string  `json:"targetDate"`
	Phase       *string  `json:"phase"`
	LeadSub     *string  `json:"leadSub"`
	LeadName    *string  `json:"-"`
	TeamIDs     []string `json:"teamIds"`
	Color       *string  `json:"color"`
}

type ProjectPatch struct {
	Name        *string       `json:"name"`
	Description *string       `json:"description"`
	Outcome     *string       `json:"outcome"`
	StartDate   Field[string] `json:"startDate"`
	TargetDate  Field[string] `json:"targetDate"`
	Phase       Field[string] `json:"phase"`
	LeadSub     Field[string] `json:"leadSub"`
	LeadName    *string       `json:"-"`
	TeamIDs     []string      `json:"teamIds"`
	Color       *string       `json:"color"`
	Archived    *bool         `json:"archived"`
}

// Only progress excludes containers. Membership comes from the issue itself,
// never from a parent or the parent's other descendants.
const projectWorkSQL = `d.type NOT IN ('epic','story') AND s.category<>'canceled'`
const projectDoneSQL = `d.type NOT IN ('epic','story') AND s.category='completed'`
const projectSelect = `SELECT p.id,p.name,p.description,p.outcome,
	to_char(p.start_date,'YYYY-MM-DD'),to_char(p.target_date,'YYYY-MM-DD'),p.phase,
	(SELECT count(*) FROM tracker_project_document WHERE workspace_id=p.workspace_id AND project_id=p.id),
	p.color,p.archived_at IS NOT NULL,count(d.id),count(d.id) FILTER (WHERE s.category NOT IN ('completed','canceled')),
	count(*) FILTER (WHERE ` + projectWorkSQL + `),count(*) FILTER (WHERE ` + projectDoneSQL + `),
	coalesce(sum(` + pointsSQL + `) FILTER (WHERE ` + projectWorkSQL + `),0),
	coalesce(sum(` + pointsSQL + `) FILTER (WHERE ` + projectDoneSQL + `),0),
	p.created_at,p.updated_at,p.lead_sub,p.lead_name,
	ARRAY(SELECT team_id FROM tracker_project_team WHERE workspace_id=p.workspace_id AND project_id=p.id ORDER BY team_id),
	latest.health,latest.created_at
	FROM tracker_project p
	LEFT JOIN LATERAL (
		SELECT health,created_at FROM tracker_project_update
		WHERE workspace_id=p.workspace_id AND project_id=p.id` + projectUpdateOrderSQL + `LIMIT 1
	) latest ON true
	LEFT JOIN tracker_issue d ON d.project_id=p.id AND d.workspace_id=p.workspace_id AND d.deleted_at IS NULL
	LEFT JOIN tracker_status s ON s.id=d.status_id `
const projectGroupSQL = ` GROUP BY p.id,p.workspace_id,latest.health,latest.created_at`

func scanProject(row scanner) (domain.Project, error) {
	var item domain.Project
	var sub, name sql.NullString
	err := row.Scan(&item.ID, &item.Name, &item.Description, &item.Outcome,
		&item.StartDate, &item.TargetDate, &item.Phase, &item.DocumentCount,
		&item.Color, &item.Archived, &item.IssueCount, &item.OpenIssueCount,
		&item.Progress.Total, &item.Progress.Completed, &item.Progress.Points.Total, &item.Progress.Points.Completed,
		&item.CreatedAt, &item.UpdatedAt, &sub, &name, pq.Array(&item.TeamIDs), &item.Health, &item.LastUpdateAt)
	if sub.Valid {
		item.Lead = &domain.Person{Sub: sub.String, Name: name.String}
	}
	if item.LastUpdateAt != nil {
		*item.LastUpdateAt = item.LastUpdateAt.UTC()
	}
	item.CreatedAt = item.CreatedAt.UTC()
	item.UpdatedAt = item.UpdatedAt.UTC()
	return item, err
}

func (t *Tx) Projects(includeArchived bool) ([]domain.Project, error) {
	items := []domain.Project{}
	rows, err := t.SQL.QueryContext(t.Context, projectSelect+`WHERE p.workspace_id=$1 AND ($2 OR p.archived_at IS NULL)`+projectGroupSQL+` ORDER BY p.name,p.id`, t.WorkspaceID, includeArchived)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		item, err := scanProject(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (t *Tx) Project(id string) (domain.Project, error) {
	return scanProject(t.SQL.QueryRowContext(t.Context, projectSelect+`WHERE p.workspace_id=$1 AND p.id=$2`+projectGroupSQL, t.WorkspaceID, id))
}

// InWorkspace holds the workspace write lock through validation and replacement.
// item has the requested archive state and the existing lead and team links.
func (t *Tx) validateProjectCoordination(item *domain.Project, leadSub *string, teamIDs []string) error {
	if leadSub != nil {
		if err := domain.ValidateProjectLead(*leadSub); err != nil {
			return err
		}
		if item.Archived && (item.Lead == nil || item.Lead.Sub != *leadSub) {
			return &domain.FieldError{Path: "leadSub", Message: "Archived projects cannot receive a new lead"}
		}
	}
	if len(teamIDs) == 0 || slices.Equal(teamIDs, item.TeamIDs) {
		return nil
	}
	if len(teamIDs) > 50 {
		return &domain.FieldError{Path: "teamIds", Message: "At most 50 teams may participate"}
	}
	for _, id := range teamIDs {
		if !domain.ValidID(id) {
			return &domain.FieldError{Path: "teamIds", Message: "Expected team IDs"}
		}
	}
	// A team counts only once. Existing links survive archiving of either side.
	var matches int
	err := t.SQL.QueryRowContext(t.Context, `SELECT count(*) FROM tracker_team WHERE workspace_id=$1 AND id=ANY($2)
		AND ((NOT $3 AND archived_at IS NULL) OR id=ANY($4))`,
		t.WorkspaceID, pq.Array(teamIDs), item.Archived, pq.Array(item.TeamIDs)).Scan(&matches)
	if err != nil {
		return err
	}
	if matches != len(teamIDs) {
		return &domain.FieldError{Path: "teamIds", Message: "Teams must be distinct and belong to this workspace; new links require an active project and team"}
	}
	return nil
}

func (t *Tx) replaceProjectTeams(id string, before, after []string) error {
	if after == nil || slices.Equal(before, after) {
		return nil
	}
	if len(before) != 0 {
		if err := t.Exec(`DELETE FROM tracker_project_team WHERE workspace_id=$1 AND project_id=$2 AND NOT (team_id=ANY($3))`,
			t.WorkspaceID, id, pq.Array(after)); err != nil {
			return err
		}
	}
	if len(after) == 0 {
		return nil
	}
	return t.Exec(`INSERT INTO tracker_project_team (workspace_id,project_id,team_id)
		SELECT $1,$2,unnest($3::text[]) ON CONFLICT DO NOTHING`, t.WorkspaceID, id, pq.Array(after))
}

func (t *Tx) CreateProject(input ProjectCreate, actor domain.Actor) (domain.Project, error) {
	item := domain.Project{
		ID: ulid.Make().String(), Name: strings.TrimSpace(input.Name), Description: input.Description, Color: "gray",
		Outcome: input.Outcome, StartDate: input.StartDate, TargetDate: input.TargetDate, Phase: input.Phase,
	}
	if !domain.Can(actor, domain.CreateProject, domain.Target{}) {
		return item, httpx.Forbidden()
	}
	if input.Color != nil {
		item.Color = *input.Color
	}
	if err := domain.ValidateProject(item); err != nil {
		return item, invalid(err.Error())
	}
	if err := t.validateProjectCoordination(&item, input.LeadSub, input.TeamIDs); err != nil {
		return item, err
	}
	if err := t.Exec(`INSERT INTO tracker_project (id,workspace_id,name,description,color,outcome,start_date,target_date,phase,lead_sub,lead_name)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11,$10))`,
		item.ID, t.WorkspaceID, item.Name, item.Description, item.Color, item.Outcome,
		item.StartDate, item.TargetDate, item.Phase, input.LeadSub, input.LeadName); err != nil {
		return item, err
	}
	if err := t.replaceProjectTeams(item.ID, nil, input.TeamIDs); err != nil {
		return item, err
	}
	return t.Project(item.ID)
}

func (t *Tx) PatchProject(id string, input ProjectPatch, actor domain.Actor) (domain.Project, error) {
	if !domain.Can(actor, domain.EditProject, domain.Target{}) || (input.Archived != nil && !domain.Can(actor, domain.ArchiveProject, domain.Target{})) {
		return domain.Project{}, httpx.Forbidden()
	}
	item, err := t.Project(id)
	if err != nil {
		return item, err
	}
	if input.Name != nil {
		item.Name = strings.TrimSpace(*input.Name)
	}
	if input.Description != nil {
		item.Description = *input.Description
	}
	if input.Outcome != nil {
		item.Outcome = *input.Outcome
	}
	if input.StartDate.Present {
		item.StartDate = input.StartDate.Value
	}
	if input.TargetDate.Present {
		item.TargetDate = input.TargetDate.Value
	}
	if input.Phase.Present {
		item.Phase = input.Phase.Value
	}
	if input.Color != nil {
		item.Color = *input.Color
	}
	if input.Archived != nil {
		item.Archived = *input.Archived
	}
	if err := domain.ValidateProject(item); err != nil {
		return item, invalid(err.Error())
	}
	if err := t.validateProjectCoordination(&item, input.LeadSub.Value, input.TeamIDs); err != nil {
		return item, err
	}
	leadSub, leadName := input.LeadSub.Value, input.LeadName
	if item.Lead != nil && (!input.LeadSub.Present || (leadSub != nil && *leadSub == item.Lead.Sub)) {
		leadSub, leadName = &item.Lead.Sub, &item.Lead.Name
	}
	if err := t.Exec(`UPDATE tracker_project SET name=$3,description=$4,color=$5,
		archived_at=CASE WHEN $6 THEN coalesce(archived_at,now()) ELSE NULL END,
		outcome=$7,start_date=$8,target_date=$9,phase=$10,lead_sub=$11,lead_name=coalesce($12,$11),updated_at=now()
		WHERE workspace_id=$1 AND id=$2`,
		t.WorkspaceID, id, item.Name, item.Description, item.Color, item.Archived, item.Outcome,
		item.StartDate, item.TargetDate, item.Phase, leadSub, leadName); err != nil {
		return item, err
	}
	if err := t.replaceProjectTeams(id, item.TeamIDs, input.TeamIDs); err != nil {
		return item, err
	}
	return t.Project(id)
}

func (t *Tx) DeleteProject(id string, actor domain.Actor) error {
	if !domain.Can(actor, domain.DeleteProject, domain.Target{}) {
		return httpx.Forbidden()
	}
	var issues, history, documents bool
	err := t.SQL.QueryRowContext(t.Context, `SELECT
		EXISTS (SELECT 1 FROM tracker_issue WHERE workspace_id=$1 AND project_id=$2 AND deleted_at IS NULL),
		EXISTS (SELECT 1 FROM tracker_project_update WHERE workspace_id=$1 AND project_id=$2)
		OR EXISTS (SELECT 1 FROM tracker_milestone WHERE workspace_id=$1 AND project_id=$2),
		EXISTS (SELECT 1 FROM tracker_project_document WHERE workspace_id=$1 AND project_id=$2)
		FROM tracker_project WHERE workspace_id=$1 AND id=$2`, t.WorkspaceID, id).Scan(&issues, &history, &documents)
	if err != nil {
		return err
	}
	if issues {
		return httpx.Conflict("Project has issues; archive it instead")
	}
	if history {
		return httpx.Conflict("Project has reports or milestones; archive it instead")
	}
	if documents {
		return httpx.Conflict("Project has documents; archive it instead")
	}
	// Soft-deleted issues must not prevent deletion under the RESTRICT foreign key.
	// Their historical project activity remains intact.
	if err := t.Exec(`UPDATE tracker_issue SET project_id=NULL WHERE workspace_id=$1 AND project_id=$2 AND deleted_at IS NOT NULL`, t.WorkspaceID, id); err != nil {
		return err
	}
	return t.Exec(`DELETE FROM tracker_project WHERE workspace_id=$1 AND id=$2`, t.WorkspaceID, id)
}

func (t *Tx) projectArchived(id string) (bool, error) {
	if !domain.ValidID(id) {
		return false, sql.ErrNoRows
	}
	var archived bool
	err := t.SQL.QueryRowContext(t.Context, `SELECT archived_at IS NOT NULL FROM tracker_project WHERE workspace_id=$1 AND id=$2`, t.WorkspaceID, id).Scan(&archived)
	return archived, err
}

func (t *Tx) validateProjectAssignment(id *string) error {
	if id == nil {
		return nil
	}
	archived, err := t.projectArchived(*id)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && archived) {
		return &domain.FieldError{Path: "projectId", Message: "Project must be active and belong to this workspace"}
	}
	return err
}
