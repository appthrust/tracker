package store

import (
	"database/sql"
	"errors"
	"regexp"
	"strings"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/oklog/ulid/v2"
)

const agentColumns = `a.id,a.handle,a.name,a.description,a.owner_sub,a.owner_name,a.disabled,a.created_at,a.updated_at,
 (SELECT count(*) FROM tracker_run r JOIN tracker_issue i ON i.id=r.issue_id WHERE r.agent_id=a.id AND i.deleted_at IS NULL AND r.state IN ('running','waiting') AND r.lease_expires_at >= $2),
 (SELECT count(*) FROM tracker_request q JOIN tracker_issue i ON i.id=q.issue_id WHERE i.workspace_id=a.workspace_id AND i.deleted_at IS NULL AND q.from_sub='agent:'||a.id AND q.state='open'),
 a.last_seen_at,a.registered_key`

func scanAgent(row scanner) (domain.Agent, error) {
	var a domain.Agent
	err := row.Scan(&a.ID, &a.Handle, &a.Name, &a.Description, &a.Owner.Sub, &a.Owner.Name, &a.Disabled, &a.CreatedAt, &a.UpdatedAt, &a.ActiveRuns, &a.OpenRequests, &a.LastSeenAt, &a.RegisteredByKey)
	return a, err
}

func (t *Tx) Agent(id string) (domain.Agent, error) {
	return scanAgent(t.SQL.QueryRowContext(t.Context, `SELECT `+agentColumns+` FROM tracker_agent a WHERE a.workspace_id=$1 AND a.id=$3`, t.WorkspaceID, t.now(), id))
}

func (t *Tx) AgentBySubject(subject string) (domain.Actor, error) {
	// A registered external key is never the identity of the dedicated Pod.
	if t.Ergo != nil && subject == t.Ergo.AgentHandle {
		return domain.Actor{}, httpx.Forbidden()
	}
	// A request routed to an older revision must respect the current
	// reservation too, not just the policy that process loaded at startup.
	a, err := scanAgent(t.SQL.QueryRowContext(t.Context, `SELECT `+agentColumns+` FROM tracker_agent a
 WHERE a.workspace_id=$1 AND a.handle=$3 AND NOT EXISTS (
 SELECT 1 FROM tracker_sandbox_approval p WHERE p.workspace_id=a.workspace_id AND p.agent_id=a.id AND p.revoked_at IS NULL
 )`, t.WorkspaceID, t.now(), subject))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Actor{}, httpx.Fail(403, "key_subject", "The access key subject is not registered; call POST /api/tracker/v1/agents/register")
	}
	if err != nil {
		return domain.Actor{}, err
	}
	if a.Disabled {
		return domain.Actor{}, httpx.Fail(403, "key_subject", "The access key subject is not an active registered agent")
	}
	return domain.Actor{Person: a.Person(), Kind: "agent", AgentID: a.ID, Role: "Viewer", Key: true}, nil
}

func (t *Tx) Agents(includeDisabled bool) ([]domain.Agent, error) {
	list := []domain.Agent{}
	rows, err := t.SQL.QueryContext(t.Context, `SELECT `+agentColumns+` FROM tracker_agent a WHERE a.workspace_id=$1 AND ($3 OR NOT a.disabled) ORDER BY a.handle`, t.WorkspaceID, t.now(), includeDisabled)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		a, err := scanAgent(rows)
		if err != nil {
			return nil, err
		}
		a.ErgoDisclosure = t.Ergo != nil && a.Handle == t.Ergo.AgentHandle
		list = append(list, a)
	}
	return list, rows.Err()
}

type AgentCreate struct {
	Handle      string `json:"handle"`
	Name        string `json:"name"`
	Description string `json:"description"`
	OwnerSub    string `json:"ownerSub"`
}

var agentHandle = regexp.MustCompile(`^[a-z][a-z0-9-]{1,30}$`)

func (t *Tx) CreateAgent(input AgentCreate, owner domain.Person, actor domain.Actor) (domain.Agent, error) {
	if !domain.Can(actor, domain.ManageWorkspace, domain.Target{}) {
		return domain.Agent{}, httpx.Forbidden()
	}
	if !agentHandle.MatchString(input.Handle) || !domain.Text(input.Name, 1, 200) || len(input.Description) > 4096 {
		return domain.Agent{}, invalid("Invalid agent handle, name or description")
	}
	if !domain.Text(owner.Sub, 1, 4096) || domain.ActorKind(owner.Sub) != "person" {
		return domain.Agent{}, invalid("An agent owner must be a person")
	}
	id := ulid.Make().String()
	if err := t.Exec(`INSERT INTO tracker_agent(id,workspace_id,handle,name,description,owner_sub,owner_name) VALUES($1,$2,$3,$4,$5,$6,$7)`, id, t.WorkspaceID, input.Handle, strings.TrimSpace(input.Name), input.Description, owner.Sub, owner.Name); err != nil {
		return domain.Agent{}, err
	}
	return t.Agent(id)
}

type AgentRegister struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	OwnerSub    string `json:"ownerSub"`
}

func (t *Tx) RegisterAgent(input AgentRegister, actor domain.Actor, keyName string) (domain.Agent, bool, error) {
	if !actor.Key || actor.Kind != "agent" {
		return domain.Agent{}, false, httpx.Forbidden()
	}
	handle := actor.Sub
	if actor.Agent != nil {
		handle = actor.Agent.Handle
	}
	if !agentHandle.MatchString(handle) {
		return domain.Agent{}, false, invalid("Invalid agent handle, name or description")
	}
	existing, err := scanAgent(t.SQL.QueryRowContext(t.Context, `SELECT `+agentColumns+` FROM tracker_agent a WHERE a.workspace_id=$1 AND a.handle=$3`, t.WorkspaceID, t.now(), handle))
	if err == nil {
		if existing.Disabled {
			return domain.Agent{}, false, httpx.Fail(403, "key_subject", "The access key subject is not an active registered agent")
		}
		return existing, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return domain.Agent{}, false, err
	}
	if !domain.Text(input.Name, 1, 200) || len(input.Description) > 4096 {
		return domain.Agent{}, false, invalid("Invalid agent handle, name or description")
	}
	if !domain.Text(input.OwnerSub, 1, 4096) || domain.ActorKind(input.OwnerSub) != "person" {
		return domain.Agent{}, false, &domain.FieldError{Path: "ownerSub", Message: "Owner must be a person with a signed-in write in this workspace"}
	}
	name, err := t.KnownName(input.OwnerSub)
	if err != nil {
		return domain.Agent{}, false, err
	}
	if name == "" {
		return domain.Agent{}, false, &domain.FieldError{Path: "ownerSub", Message: "Owner must be a person with a signed-in write in this workspace"}
	}
	id := ulid.Make().String()
	if err := t.Exec(`INSERT INTO tracker_agent(id,workspace_id,handle,name,description,owner_sub,owner_name,registered_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
		id, t.WorkspaceID, handle, strings.TrimSpace(input.Name), input.Description, input.OwnerSub, name, keyName); err != nil {
		return domain.Agent{}, false, err
	}
	item, err := t.Agent(id)
	return item, true, err
}

func (t *Tx) AgentAssignee(sub string) (*domain.Person, error) {
	a, err := t.Agent(strings.TrimPrefix(sub, "agent:"))
	if errors.Is(err, sql.ErrNoRows) || (err == nil && a.Disabled) {
		return nil, &domain.FieldError{Path: "assigneeSub", Message: "Agent must be active and belong to this workspace"}
	}
	if err != nil {
		return nil, err
	}
	p := a.Person()
	return &p, nil
}

func (t *Tx) issueActor(person domain.Person) (domain.Actor, error) {
	actor := domain.Actor{Person: person, Kind: domain.ActorKind(person.Sub)}
	if actor.Kind == "agent" {
		a, err := t.Agent(strings.TrimPrefix(person.Sub, "agent:"))
		if err != nil {
			return actor, err
		}
		if a.Disabled {
			return actor, httpx.Forbidden()
		}
		actor.Person, actor.AgentID = a.Person(), a.ID
	}
	return actor, nil
}

func (t *Tx) completionAllowed(person domain.Person, category string) error {
	if domain.ActorKind(person.Sub) == "person" {
		return nil
	}
	var policy string
	if err := t.SQL.QueryRowContext(t.Context, `SELECT agent_completion FROM tracker_workspace WHERE id=$1`, t.WorkspaceID).Scan(&policy); err != nil {
		return err
	}
	actor := domain.Actor{Person: person, Kind: domain.ActorKind(person.Sub)}
	if !domain.Can(actor, domain.SetStatus, domain.Target{Category: category, AgentCompletion: policy}) {
		return httpx.Forbidden()
	}
	return nil
}

// Only a person delegating to the configured, active agent can dispatch work.
// Resolve the handle from this workspace, never from the supplied snapshot.
func (t *Tx) delegation(person domain.Person, assignee *domain.Person, previous *domain.Issue) (delegator *domain.Person, sandbox *domain.Actor, err error) {
	if assignee == nil || domain.ActorKind(assignee.Sub) != "agent" {
		return nil, nil, nil
	}
	target, err := t.AgentAssignee(assignee.Sub)
	if err != nil {
		return nil, nil, err
	}
	actor, err := t.issueActor(person)
	if err != nil {
		return nil, nil, err
	}
	reporter := person.Sub
	if previous != nil {
		reporter = previous.Reporter.Sub
	}
	if !domain.Can(actor, domain.AssignAgent, domain.Target{OwnerSub: assignee.Sub, ReporterSub: reporter}) {
		return nil, nil, httpx.Forbidden()
	}
	if t.Ergo != nil && (target.Agent.Handle == t.Ergo.AgentHandle || target.Agent.ID == t.Ergo.AgentID || target.Agent.Handle == t.sandboxAgent) {
		if previous == nil || actor.Kind != "person" || target.Agent.Handle != t.sandboxAgent ||
			target.Agent.ID != t.Ergo.AgentID || target.Agent.Handle != t.Ergo.AgentHandle {
			return nil, nil, httpx.Forbidden()
		}
	}
	// Repeating the assignee, even as the agent that reported the issue,
	// cannot transfer the original person's review to another delegator.
	if target.Agent.Handle == t.sandboxAgent && previous != nil && previous.Assignee != nil && previous.Assignee.Sub == assignee.Sub {
		return previous.Delegator, nil, nil
	}
	if actor.Kind == "agent" {
		return &actor.Agent.Owner, nil, nil
	}
	if target.Agent.Handle == t.sandboxAgent {
		sandbox = &domain.Actor{Person: *target, Kind: "agent", AgentID: target.Agent.ID}
	}
	return &person, sandbox, nil
}

func (t *Tx) saveDelegator(id string, person *domain.Person) error {
	var sub, name any
	if person != nil {
		sub, name = person.Sub, person.Name
	}
	return t.Exec(`UPDATE tracker_issue SET delegator_sub=$3,delegator_name=$4 WHERE workspace_id=$1 AND id=$2`, t.WorkspaceID, id, sub, name)
}

type AgentPatch struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	OwnerSub    *string `json:"ownerSub"`
	Disabled    *bool   `json:"disabled"`
}

func (t *Tx) PatchAgent(id string, input AgentPatch, owner *domain.Person, actor domain.Actor) (domain.Agent, error) {
	if !domain.Can(actor, domain.ManageWorkspace, domain.Target{}) {
		return domain.Agent{}, httpx.Forbidden()
	}
	a, err := t.Agent(id)
	if err != nil {
		return a, err
	}
	ownerChanged := owner != nil && owner.Sub != a.Owner.Sub
	if input.Name != nil {
		a.Name = strings.TrimSpace(*input.Name)
	}
	if input.Description != nil {
		a.Description = *input.Description
	}
	if owner != nil {
		a.Owner = *owner
	}
	if input.Disabled != nil {
		a.Disabled = *input.Disabled
	}
	if !domain.Text(a.Name, 1, 200) || len(a.Description) > 4096 || !domain.Text(a.Description, 0, 4096) {
		return a, invalid("Invalid agent name or description")
	}
	if !domain.Text(a.Owner.Sub, 1, 4096) || domain.ActorKind(a.Owner.Sub) != "person" {
		return a, invalid("An agent owner must be a person")
	}
	if err := t.Exec(`UPDATE tracker_agent SET name=$3,description=$4,owner_sub=$5,owner_name=$6,disabled=$7,updated_at=$8 WHERE workspace_id=$1 AND id=$2`,
		t.WorkspaceID, id, a.Name, a.Description, a.Owner.Sub, a.Owner.Name, a.Disabled, t.now()); err != nil {
		return a, err
	}
	if a.Disabled || ownerChanged {
		rows, err := t.SQL.QueryContext(t.Context, `SELECT r.id FROM tracker_run r JOIN tracker_issue i ON i.id=r.issue_id
 WHERE i.workspace_id=$1 AND r.agent_id=$2 AND r.state IN ('running','waiting')
 AND ($3 OR EXISTS (SELECT 1 FROM tracker_sandbox_run m WHERE m.run_id=r.id AND m.approval_id IS NOT NULL)) ORDER BY r.id`, t.WorkspaceID, id, a.Disabled)
		if err != nil {
			return a, err
		}
		ids := []string{}
		for rows.Next() {
			var runID string
			if err := rows.Scan(&runID); err != nil {
				rows.Close()
				return a, err
			}
			ids = append(ids, runID)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			return a, err
		}
		for _, runID := range ids {
			if err := t.closeRun(runID, "canceled", "canceled_by:"+actor.Sub, actor.Person); err != nil {
				return a, err
			}
		}
		predicate := `q.from_sub=$2`
		if !a.Disabled {
			predicate += ` AND EXISTS (SELECT 1 FROM tracker_sandbox_run m WHERE m.run_id=q.run_id AND m.approval_id IS NOT NULL)`
		}
		if err := t.withdrawRequests(predicate, "agent:"+id, actor.Person); err != nil {
			return a, err
		}
	}
	return t.Agent(id)
}

// ObserveAgent is called after assertion authentication, including GET requests.
// The predicate bounds writes to once per minute across every key for a handle.
func (t *Tx) ObserveAgent(handle string) error {
	if t.Ergo != nil && handle == t.Ergo.AgentHandle {
		return nil
	}
	return t.Exec(`UPDATE tracker_agent SET last_seen_at=$3 WHERE workspace_id=$1 AND handle=$2 AND NOT disabled AND (last_seen_at IS NULL OR last_seen_at <= $3::timestamptz - interval '1 minute')`, t.WorkspaceID, handle, t.now())
}
