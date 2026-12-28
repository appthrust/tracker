package store

import (
	"database/sql"
	"encoding/json"
	"strings"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/oklog/ulid/v2"
)

type ProjectDocumentCreate struct {
	Title string `json:"title"`
	Kind  string `json:"kind"`
	Body  string `json:"body"`
}

type ProjectDocumentPatch struct {
	ExpectedRevision int64   `json:"expectedRevision"`
	Title            *string `json:"title"`
	Kind             *string `json:"kind"`
	Body             *string `json:"body"`
	Archived         *bool   `json:"archived"`
}

type DocumentRevisionPage struct {
	Items      []domain.ProjectDocumentSummary `json:"items"`
	NextBefore *int64                          `json:"nextBefore"`
}

const documentSummarySQL = `SELECT d.id,d.project_id,r.title,r.kind,r.revision,r.archived,d.created_at,r.updated_at,d.author,r.editor`
const documentFromSQL = ` FROM tracker_project_document d
	JOIN tracker_project_document_revision r ON r.workspace_id=d.workspace_id AND r.project_id=d.project_id AND r.document_id=d.id
	WHERE d.workspace_id=$1 AND d.project_id=$2 `

func scanProjectDocument(row scanner, withBody bool) (domain.ProjectDocument, error) {
	var item domain.ProjectDocument
	var author, editor []byte
	fields := []any{&item.ID, &item.ProjectID, &item.Title, &item.Kind, &item.Revision, &item.Archived,
		&item.CreatedAt, &item.UpdatedAt, &author, &editor, &item.Body}
	if !withBody {
		fields = fields[:len(fields)-1]
	}
	if err := row.Scan(fields...); err != nil {
		return item, err
	}
	item.CreatedAt = item.CreatedAt.UTC()
	item.UpdatedAt = item.UpdatedAt.UTC()
	if err := json.Unmarshal(author, &item.Author); err != nil {
		return item, err
	}
	if err := json.Unmarshal(editor, &item.Editor); err != nil {
		return item, err
	}
	return item, nil
}

func (t *Tx) documentSummaries(filter string, args ...any) ([]domain.ProjectDocumentSummary, error) {
	rows, err := t.SQL.QueryContext(t.Context, documentSummarySQL+documentFromSQL+filter, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []domain.ProjectDocumentSummary{}
	for rows.Next() {
		item, err := scanProjectDocument(rows, false)
		if err != nil {
			return nil, err
		}
		items = append(items, item.ProjectDocumentSummary)
	}
	return items, rows.Err()
}

func (t *Tx) ProjectDocuments(projectID string) ([]domain.ProjectDocumentSummary, error) {
	if _, err := t.projectArchived(projectID); err != nil {
		return nil, err
	}
	return t.documentSummaries(`AND r.revision=d.revision ORDER BY r.updated_at DESC,d.id DESC`, t.WorkspaceID, projectID)
}

// A nil revision reads the head. Both lookups use the full project and document key.
func (t *Tx) ProjectDocument(projectID, documentID string, revision *int64) (domain.ProjectDocument, error) {
	if !domain.ValidID(projectID) || !domain.ValidID(documentID) {
		return domain.ProjectDocument{}, sql.ErrNoRows
	}
	return scanProjectDocument(t.SQL.QueryRowContext(t.Context, documentSummarySQL+`,r.body`+documentFromSQL+
		`AND d.id=$3 AND r.revision=coalesce($4,d.revision)`, t.WorkspaceID, projectID, documentID, revision), true)
}

func (t *Tx) ProjectDocumentRevisions(projectID, documentID string, before *int64) (DocumentRevisionPage, error) {
	var page DocumentRevisionPage
	if !domain.ValidID(projectID) || !domain.ValidID(documentID) {
		return page, sql.ErrNoRows
	}
	items, err := t.documentSummaries(`AND d.id=$3 AND ($4::bigint IS NULL OR r.revision<$4) ORDER BY r.revision DESC LIMIT 20`,
		t.WorkspaceID, projectID, documentID, before)
	if err != nil {
		return page, err
	}
	page.Items = items
	if len(items) == 0 {
		// An empty page (before=1) is not the same as an unknown document.
		var head int64
		err := t.SQL.QueryRowContext(t.Context, `SELECT revision FROM tracker_project_document
			WHERE workspace_id=$1 AND project_id=$2 AND id=$3`, t.WorkspaceID, projectID, documentID).Scan(&head)
		return page, err
	}
	// Revision numbers are contiguous from one and never removed.
	if last := items[len(items)-1].Revision; last > 1 {
		page.NextBefore = &last
	}
	return page, nil
}

func (t *Tx) requireActiveDocumentProject(projectID string) error {
	archived, err := t.projectArchived(projectID)
	if err != nil {
		return err
	}
	if archived {
		return httpx.Conflict("Cannot change documents on an archived project")
	}
	return nil
}

// Capture the authenticated identity, not Directory contact details or a later
// version of an agent's name and owner.
func documentActor(actor domain.Actor) domain.Person {
	person := domain.Person{Sub: actor.Sub, Name: actor.Name}
	if actor.Agent != nil {
		agent := *actor.Agent
		agent.Owner = domain.Person{Sub: agent.Owner.Sub, Name: agent.Owner.Name}
		person.Agent = &agent
	}
	return person
}

func (t *Tx) CreateProjectDocument(projectID string, input ProjectDocumentCreate, actor domain.Actor) (domain.ProjectDocument, error) {
	var item domain.ProjectDocument
	if !domain.Can(actor, domain.EditProject, domain.Target{}) {
		return item, httpx.Forbidden()
	}
	if err := t.requireActiveDocumentProject(projectID); err != nil {
		return item, err
	}
	item.Title, item.Kind, item.Body = strings.TrimSpace(input.Title), input.Kind, input.Body
	if err := domain.ValidateProjectDocument(item); err != nil {
		return item, err
	}
	item.ID, item.ProjectID, item.Revision = ulid.Make().String(), projectID, 1
	item.Author, item.CreatedAt = documentActor(actor), t.now()
	item.Editor, item.UpdatedAt = item.Author, item.CreatedAt
	return item, t.appendDocumentRevision(item)
}

func (t *Tx) PatchProjectDocument(projectID, documentID string, input ProjectDocumentPatch, actor domain.Actor) (domain.ProjectDocument, error) {
	var item domain.ProjectDocument
	if !domain.Can(actor, domain.EditProject, domain.Target{}) {
		return item, httpx.Forbidden()
	}
	if err := domain.ValidateDocumentRevision("expectedRevision", input.ExpectedRevision); err != nil {
		return item, err
	}
	content := input.Title != nil || input.Kind != nil || input.Body != nil
	if !content && input.Archived == nil {
		return item, invalid("Specify at least one document field")
	}
	// InWorkspace holds the workspace write lock across the head read, project
	// check and append, serializing competing edits and project archival.
	current, err := t.ProjectDocument(projectID, documentID, nil)
	if err != nil {
		return item, err
	}
	if err := t.requireActiveDocumentProject(projectID); err != nil {
		return item, err
	}
	if input.ExpectedRevision != current.Revision {
		return item, httpx.Conflict("Document has changed; reload before editing")
	}
	if current.Archived && (content || input.Archived == nil || *input.Archived) {
		return item, httpx.Conflict("Archived documents can only be restored")
	}
	item = current
	if input.Title != nil {
		item.Title = strings.TrimSpace(*input.Title)
	}
	if input.Kind != nil {
		item.Kind = *input.Kind
	}
	if input.Body != nil {
		item.Body = *input.Body
	}
	if input.Archived != nil {
		item.Archived = *input.Archived
	}
	if item.Title == current.Title && item.Kind == current.Kind && item.Body == current.Body && item.Archived == current.Archived {
		return current, nil
	}
	if err := domain.ValidateProjectDocument(item); err != nil {
		return item, err
	}
	item.Revision++
	item.Editor, item.UpdatedAt = documentActor(actor), t.now()
	return item, t.appendDocumentRevision(item)
}

func (t *Tx) appendDocumentRevision(item domain.ProjectDocument) error {
	editor, err := jsonValue(item.Editor)
	if err != nil {
		return err
	}
	if item.Revision == 1 {
		err = t.Exec(`INSERT INTO tracker_project_document (workspace_id,project_id,id,revision,author,created_at)
			VALUES ($1,$2,$3,1,$4,$5)`, t.WorkspaceID, item.ProjectID, item.ID, editor, item.CreatedAt)
	} else {
		err = t.Exec(`UPDATE tracker_project_document SET revision=$4 WHERE workspace_id=$1 AND project_id=$2 AND id=$3`,
			t.WorkspaceID, item.ProjectID, item.ID, item.Revision)
	}
	if err != nil {
		return err
	}
	return t.Exec(`INSERT INTO tracker_project_document_revision
		(workspace_id,project_id,document_id,revision,title,kind,body,archived,editor,updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, t.WorkspaceID, item.ProjectID, item.ID, item.Revision,
		item.Title, item.Kind, item.Body, item.Archived, editor, item.UpdatedAt)
}
