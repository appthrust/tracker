package store

import (
	"encoding/base64"
	"encoding/json"
	"time"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/oklog/ulid/v2"
)

type ProjectUpdateCreate struct {
	Health string `json:"health"`
	Body   string `json:"body"`
}

type ProjectUpdatePage struct {
	Items      []domain.ProjectUpdate `json:"items"`
	NextCursor *string                `json:"nextCursor"`
}

type projectUpdateCursor struct {
	ProjectID string    `json:"projectId"`
	ID        string    `json:"id"`
	At        time.Time `json:"at"`
}

const projectUpdateOrderSQL = ` ORDER BY created_at DESC,id DESC `

func (t *Tx) ProjectUpdates(projectID, cursor string, limit int) (ProjectUpdatePage, error) {
	page := ProjectUpdatePage{Items: []domain.ProjectUpdate{}}
	if limit < 1 || limit > 100 {
		return page, invalid("Limit must be between 1 and 100")
	}
	if _, err := t.projectArchived(projectID); err != nil {
		return page, err
	}
	query := `SELECT id,author_sub,author_name,health,body,created_at FROM tracker_project_update
		WHERE workspace_id=$1 AND project_id=$2`
	args := []any{t.WorkspaceID, projectID, limit + 1}
	if cursor != "" {
		var c projectUpdateCursor
		data, err := base64.RawURLEncoding.DecodeString(cursor)
		if err != nil || json.Unmarshal(data, &c) != nil || c.ProjectID != projectID || !domain.ValidID(c.ID) || c.At.IsZero() {
			return page, invalid("Invalid cursor")
		}
		query += ` AND (created_at,id)<($4,$5)`
		args = append(args, c.At, c.ID)
	}
	rows, err := t.SQL.QueryContext(t.Context, query+projectUpdateOrderSQL+`LIMIT $3`, args...)
	if err != nil {
		return page, err
	}
	defer rows.Close()
	for rows.Next() {
		item := domain.ProjectUpdate{ProjectID: projectID}
		if err := rows.Scan(&item.ID, &item.Author.Sub, &item.Author.Name, &item.Health, &item.Body, &item.CreatedAt); err != nil {
			return page, err
		}
		item.CreatedAt = item.CreatedAt.UTC()
		page.Items = append(page.Items, item)
	}
	if err := rows.Err(); err != nil {
		return page, err
	}
	if len(page.Items) > limit {
		page.Items = page.Items[:limit]
		last := &page.Items[limit-1]
		data, err := json.Marshal(projectUpdateCursor{ProjectID: projectID, ID: last.ID, At: last.CreatedAt})
		if err != nil {
			return page, err
		}
		next := base64.RawURLEncoding.EncodeToString(data)
		page.NextCursor = &next
	}
	// Resolve registered agents together without Directory enrichment of snapshots.
	var agents []*domain.Person
	for i := range page.Items {
		author := &page.Items[i].Author
		if domain.ActorKind(author.Sub) == "agent" {
			agents = append(agents, author)
		}
	}
	if len(agents) != 0 {
		return page, t.HydrateActors(agents)
	}
	return page, nil
}

func (t *Tx) PostProjectUpdate(projectID string, input ProjectUpdateCreate, actor domain.Actor) (domain.ProjectUpdate, error) {
	var item domain.ProjectUpdate
	if !domain.Can(actor, domain.EditProject, domain.Target{}) {
		return item, httpx.Forbidden()
	}
	archived, err := t.projectArchived(projectID)
	if err != nil {
		return item, err
	}
	if archived {
		return item, httpx.Conflict("Archived projects cannot receive reports")
	}
	if err := domain.ValidateProjectUpdate(input.Health, input.Body); err != nil {
		return item, err
	}
	item = domain.ProjectUpdate{
		ID: ulid.Make().String(), ProjectID: projectID, Health: input.Health, Body: input.Body, CreatedAt: t.now(),
		Author: domain.Person{Sub: actor.Sub, Name: actor.Name, Agent: actor.Agent},
	}
	err = t.Exec(`INSERT INTO tracker_project_update (id,workspace_id,project_id,author_sub,author_name,health,body,created_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, item.ID, t.WorkspaceID, projectID, actor.Sub, actor.Name, item.Health, item.Body, item.CreatedAt)
	return item, err
}
