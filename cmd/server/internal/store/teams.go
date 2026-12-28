package store

import (
	"database/sql"
	"strings"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/oklog/ulid/v2"
)

type TeamCreate struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

type TeamPatch struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	Archived    *bool   `json:"archived"`
}

// Count issues independently of the roster so neither count fans out.
const teamSelect = `SELECT t.id,t.name,t.description,t.creator_sub,t.archived_at IS NOT NULL,
	coalesce(bool_or(m.member_sub=$2),false),count(m.member_sub),
	(SELECT count(*) FROM tracker_issue i JOIN tracker_status s ON s.workspace_id=i.workspace_id AND s.id=i.status_id
	 WHERE i.workspace_id=t.workspace_id AND i.team_id=t.id AND i.deleted_at IS NULL AND s.category NOT IN ('completed','canceled'))
	FROM tracker_team t LEFT JOIN tracker_team_member m ON m.workspace_id=t.workspace_id AND m.team_id=t.id
	WHERE t.workspace_id=$1 `

func scanTeam(row scanner) (domain.Team, error) {
	var item domain.Team
	err := row.Scan(&item.ID, &item.Name, &item.Description, &item.CreatorSub, &item.Archived, &item.Joined, &item.MemberCount, &item.OpenIssueCount)
	return item, err
}

func (t *Tx) Teams(subject string) ([]domain.Team, error) {
	rows, err := t.SQL.QueryContext(t.Context, teamSelect+`GROUP BY t.workspace_id,t.id ORDER BY t.name,t.id`, t.WorkspaceID, subject)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []domain.Team{}
	for rows.Next() {
		item, err := scanTeam(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (t *Tx) team(id, subject string) (domain.Team, error) {
	if !domain.ValidID(id) {
		return domain.Team{}, sql.ErrNoRows
	}
	return scanTeam(t.SQL.QueryRowContext(t.Context, teamSelect+`AND t.id=$3 GROUP BY t.workspace_id,t.id`, t.WorkspaceID, subject, id))
}

func (t *Tx) TeamMembers(id string) ([]domain.Person, error) {
	if !domain.ValidID(id) {
		return nil, sql.ErrNoRows
	}
	rows, err := t.SQL.QueryContext(t.Context, `SELECT m.member_sub,m.member_name FROM tracker_team t
		LEFT JOIN tracker_team_member m ON m.workspace_id=t.workspace_id AND m.team_id=t.id
		WHERE t.workspace_id=$1 AND t.id=$2 ORDER BY m.member_name,m.member_sub`, t.WorkspaceID, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var members []domain.Person
	for rows.Next() {
		var sub, name sql.NullString
		if err := rows.Scan(&sub, &name); err != nil {
			return nil, err
		}
		if !sub.Valid {
			// The team exists, but the last member left.
			return []domain.Person{}, nil
		}
		members = append(members, domain.Person{Sub: sub.String, Name: name.String})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if members == nil {
		return nil, sql.ErrNoRows
	}
	return members, nil
}

func (t *Tx) addTeamMember(id string, member domain.Person) error {
	return t.Exec(`INSERT INTO tracker_team_member (workspace_id,team_id,member_sub,member_name) VALUES ($1,$2,$3,$4)`, t.WorkspaceID, id, member.Sub, member.Name)
}

func (t *Tx) CreateTeam(input TeamCreate, actor domain.Actor) (domain.Team, error) {
	if !domain.Can(actor, domain.CreateTeam, domain.Target{}) {
		return domain.Team{}, httpx.Forbidden()
	}
	item := domain.Team{ID: ulid.Make().String(), Name: strings.TrimSpace(input.Name), Description: input.Description, CreatorSub: actor.Sub}
	if err := domain.ValidateTeam(item); err != nil {
		return item, err
	}
	if err := t.Exec(`INSERT INTO tracker_team (workspace_id,id,name,description,creator_sub) VALUES ($1,$2,$3,$4,$5)`, t.WorkspaceID, item.ID, item.Name, item.Description, item.CreatorSub); err != nil {
		return item, err
	}
	if err := t.addTeamMember(item.ID, actor.Person); err != nil {
		return item, err
	}
	return t.team(item.ID, actor.Sub)
}

func (t *Tx) PatchTeam(id string, input TeamPatch, actor domain.Actor) (domain.Team, error) {
	item, err := t.team(id, actor.Sub)
	if err != nil {
		return item, err
	}
	if !domain.Can(actor, domain.ManageTeam, domain.Target{OwnerSub: item.CreatorSub}) {
		return item, httpx.Forbidden()
	}
	if input.Name != nil {
		item.Name = strings.TrimSpace(*input.Name)
	}
	if input.Description != nil {
		item.Description = *input.Description
	}
	if input.Archived != nil {
		item.Archived = *input.Archived
	}
	if err := domain.ValidateTeam(item); err != nil {
		return item, err
	}
	err = t.Exec(`UPDATE tracker_team SET name=$3,description=$4,archived_at=CASE WHEN $5 THEN coalesce(archived_at,now()) ELSE NULL END WHERE workspace_id=$1 AND id=$2`, t.WorkspaceID, id, item.Name, item.Description, item.Archived)
	return item, err
}

func (t *Tx) SetTeamMembership(id string, joined bool, actor domain.Actor) (domain.Team, error) {
	if !domain.Can(actor, domain.ChangeMembership, domain.Target{}) {
		return domain.Team{}, httpx.Forbidden()
	}
	// InWorkspace holds the workspace write lock across the read and change.
	item, err := t.team(id, actor.Sub)
	if err != nil || item.Joined == joined {
		return item, err
	}
	if joined {
		if item.Archived {
			return item, httpx.Conflict("Archived teams cannot be joined")
		}
		err = t.addTeamMember(id, actor.Person)
		item.MemberCount++
	} else {
		err = t.Exec(`DELETE FROM tracker_team_member WHERE workspace_id=$1 AND team_id=$2 AND member_sub=$3`, t.WorkspaceID, id, actor.Sub)
		item.MemberCount--
	}
	item.Joined = joined
	return item, err
}

func (t *Tx) validateTeamAssignment(id *string) error {
	if id == nil {
		return nil
	}
	var active bool
	if domain.ValidID(*id) {
		if err := t.SQL.QueryRowContext(t.Context, `SELECT EXISTS (SELECT 1 FROM tracker_team WHERE workspace_id=$1 AND id=$2 AND archived_at IS NULL)`, t.WorkspaceID, *id).Scan(&active); err != nil {
			return err
		}
	}
	if !active {
		return &domain.FieldError{Path: "teamId", Message: "Team must be active and belong to this workspace"}
	}
	return nil
}
