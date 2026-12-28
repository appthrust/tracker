package domain

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/oklog/ulid/v2"
)

var keyPattern = regexp.MustCompile(`^[A-Z][A-Z0-9]{1,5}$`)
var Categories = []string{"backlog", "unstarted", "started", "completed", "canceled"}
var Priorities = []string{"urgent", "high", "medium", "low", "none"}
var Types = []string{"epic", "story", "bug", "feature", "task"}
var Surfaces = []string{"dashboard", "platform-api", "apth", "builder-console", "console-app", "cluster", "other"}
var Colors = []string{"gray", "red", "orange", "yellow", "green", "teal", "blue", "indigo", "purple", "pink"}

func ValidKey(key string) bool { return keyPattern.MatchString(key) }
func ValidID(id string) bool   { _, err := ulid.ParseStrict(id); return err == nil }
func FormatIdentifier(key string, number int64) string {
	return key + "-" + strconv.FormatInt(number, 10)
}
func ParseIdentifier(raw string) (string, int64, error) {
	key, value, ok := strings.Cut(strings.ToUpper(raw), "-")
	if !ok || !ValidKey(key) || value == "" || value[0] == '0' {
		return "", 0, errors.New("Invalid issue identifier")
	}
	for _, c := range value {
		if c < '0' || c > '9' {
			return "", 0, errors.New("Invalid issue identifier")
		}
	}
	number, err := strconv.ParseInt(value, 10, 64)
	if err != nil || number < 1 {
		return "", 0, errors.New("Invalid issue identifier")
	}
	return key, number, nil
}
func DefaultStatuses() []Status {
	return []Status{
		{Name: "Backlog", Category: "backlog", Position: 0, Color: "gray"},
		{Name: "Todo", Category: "unstarted", Position: 1, Color: "gray"},
		{Name: "In Progress", Category: "started", Position: 2, Color: "yellow"},
		{Name: "In Review", Category: "started", Position: 3, Color: "blue"},
		{Name: "Done", Category: "completed", Position: 4, Color: "green"},
		{Name: "Canceled", Category: "canceled", Position: 5, Color: "gray"},
	}
}

// TransitionCompletedAt is applied only when an issue's status changes.
func TransitionCompletedAt(category string, now time.Time) *time.Time {
	if category != "completed" && category != "canceled" {
		return nil
	}
	now = now.UTC()
	return &now
}

type Action string

const (
	Read             Action = "read"
	Create           Action = "create"
	EditIssue        Action = "edit_issue"
	ControlIssue     Action = "control_issue"
	CompleteAny      Action = "complete_open_issue"
	ManageWorkspace  Action = "manage_workspace"
	DeleteIssue      Action = "delete_issue"
	EditComment      Action = "edit_comment"
	DeleteComment    Action = "delete_comment"
	DeleteAttachment Action = "delete_attachment"
	CreateView       Action = "create_view"
	ManageView       Action = "manage_view"
	CreateTeam       Action = "create_team"
	ManageTeam       Action = "manage_team"
	ChangeMembership Action = "change_team_membership"
	CreateProject    Action = "create_project"
	EditProject      Action = "edit_project"
	ArchiveProject   Action = "archive_project"
	DeleteProject    Action = "delete_project"
	SetStatus        Action = "set_status"
	AssignAgent      Action = "assign_agent"
	StartRun         Action = "start_run"
	HeartbeatRun     Action = "heartbeat_run"
	FinishRun        Action = "finish_run"
	CancelRun        Action = "cancel_run"
	AnswerRequest    Action = "answer_request"
	ManageSprint     Action = "manage_sprint"
	WithdrawRequest  Action = "withdraw_request"
	DeleteView       Action = "delete_view"
)

type Target struct {
	OwnerSub        string
	Shared          bool
	Category        string
	AgentCompletion string
	ReporterSub     string
	RequestKind     string
}

func Can(actor Actor, action Action, target Target) bool {
	if actor.Sub == "" {
		return false
	}
	agent := actor.Kind == "agent"
	admin := actor.Role == "Admin" && !actor.Key && !agent
	switch action {
	case SetStatus:
		return !agent || target.Category != "completed" || target.AgentCompletion == "direct"
	case AssignAgent:
		return !agent || (target.OwnerSub == actor.Sub && target.ReporterSub == actor.Sub)
	case StartRun, HeartbeatRun, FinishRun:
		return agent && actor.Sub == target.OwnerSub
	case CancelRun:
		return !agent || actor.Sub == target.OwnerSub
	case AnswerRequest:
		// Approval/review may never be answered by an agent.
		if agent && target.RequestKind != "question" {
			return false
		}
		return actor.Sub == target.OwnerSub || (!agent && (target.OwnerSub == "" || admin))
	case WithdrawRequest:
		return actor.Sub == target.OwnerSub
	case CompleteAny:
		// A separate grant on this key, not a property of the agent or its owner.
		return agent && actor.Key && slices.Contains(actor.Scopes, "tracker:write") &&
			slices.Contains(actor.Scopes, "tracker:complete")
	case ControlIssue:
		return !agent || actor.Sub == target.OwnerSub || actor.Sub == target.ReporterSub
	case ManageSprint:
		return !agent
	case CreateTeam, ChangeMembership, ManageTeam:
		if actor.Key || agent || ActorKind(actor.Sub) != "person" {
			return false
		}
		return action != ManageTeam || admin || actor.Sub == target.OwnerSub
	case Read, Create, EditIssue, CreateProject, EditProject:
		return true
	case ManageWorkspace, DeleteIssue, ArchiveProject, DeleteProject:
		return admin
	case EditComment:
		return actor.Sub == target.OwnerSub
	case DeleteComment, DeleteAttachment:
		return !agent && (admin || actor.Sub == target.OwnerSub)
	case CreateView:
		return !target.Shared || admin
	case DeleteView:
		return !agent && Can(actor, ManageView, target)
	case ManageView:
		if target.Shared {
			return admin
		}
		return actor.Sub == target.OwnerSub
	default:
		return false
	}
}
func ParentCycle(id, parent string, parents map[string]string) bool {
	seen := map[string]bool{id: true}
	for parent != "" {
		if seen[parent] {
			return true
		}
		seen[parent] = true
		parent = parents[parent]
	}
	return false
}

func Level(kind string) int {
	switch kind {
	case "epic":
		return 2
	case "story":
		return 1
	default:
		return 0
	}
}

// ValidateHierarchy treats an empty parent type as no parent.
func ValidateHierarchy(childType, parentType string) error {
	if parentType == "" || Level(childType) == 0 || Level(parentType) > Level(childType) {
		return nil
	}
	if childType == "epic" {
		return errors.New("Epics cannot have a parent")
	}
	return errors.New("Stories can only have an epic parent")
}
func Text(value string, min, max int) bool {
	return utf8.ValidString(value) && utf8.RuneCountInString(strings.TrimSpace(value)) >= min && utf8.RuneCountInString(value) <= max
}
func ValidateReport(kind string, report *Report) error {
	if (kind == "bug") != (report != nil) {
		return errors.New("Report is required if and only if type is bug")
	}
	if report == nil {
		return nil
	}
	if !Text(report.Environment, 1, 4096) || !slices.Contains(Surfaces, report.Surface) {
		return errors.New("Report requires an environment and a valid surface")
	}
	for _, value := range []string{report.Version, report.Steps, report.Expected, report.Actual} {
		if !Text(value, 0, 4096) {
			return errors.New("Report text must be at most 4096 characters")
		}
	}
	return nil
}
func ValidateIssue(issue Issue) error {
	if !Text(issue.Title, 1, 200) {
		return errors.New("Title must contain 1 to 200 characters")
	}
	if !utf8.ValidString(issue.Description) || len(issue.Description) > 50<<10 {
		return errors.New("Description must be valid UTF-8 and at most 50 KiB")
	}
	if !slices.Contains(Types, issue.Type) || !slices.Contains(Priorities, issue.Priority) {
		return errors.New("Invalid issue type or priority")
	}
	if issue.DueOn != nil {
		if _, err := time.Parse("2006-01-02", *issue.DueOn); err != nil {
			return errors.New("Due date must be YYYY-MM-DD")
		}
	}
	if issue.Estimate != nil && (SizePoints(*issue.Estimate) == 0 || issue.Type == "epic") {
		return &FieldError{Path: "estimate", Message: "Estimate must be XS, S, M, L, or XL and is not allowed on epics"}
	}
	return ValidateReport(issue.Type, issue.Report)
}

// FieldError identifies invalid input at the API boundary.
type FieldError struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

func (e *FieldError) Error() string { return e.Message }

func ValidateTeam(team Team) error {
	if !Text(team.Name, 1, 60) || strings.ContainsRune(team.Name, '\x00') {
		return &FieldError{Path: "name", Message: "Team name must contain 1 to 60 characters"}
	}
	if len(team.Description) > 4096 || !utf8.ValidString(team.Description) || strings.ContainsRune(team.Description, '\x00') {
		return &FieldError{Path: "description", Message: "Team description must be valid UTF-8 text without NUL and at most 4096 bytes"}
	}
	return nil
}

func validTargetDate(value *string) bool {
	if value == nil {
		return true
	}
	date, err := time.Parse(time.DateOnly, *value)
	return err == nil && date.Year() >= 1
}

func ValidateProject(project Project) error {
	if !Text(project.Name, 1, 60) {
		return errors.New("Project name must contain 1 to 60 characters")
	}
	if !utf8.ValidString(project.Description) || len(project.Description) > 4096 {
		return errors.New("Project description must be valid UTF-8 and at most 4096 bytes")
	}
	if len(project.Outcome) > 1024 || !utf8.ValidString(project.Outcome) || strings.ContainsRune(project.Outcome, '\x00') {
		return errors.New("Project outcome must be valid UTF-8 text without NUL and at most 1024 bytes")
	}
	if !validTargetDate(project.StartDate) {
		return errors.New("Project start date must be YYYY-MM-DD with a year from 0001 to 9999")
	}
	if !validTargetDate(project.TargetDate) {
		return errors.New("Project target date must be YYYY-MM-DD with a year from 0001 to 9999")
	}
	if project.StartDate != nil && project.TargetDate != nil && *project.StartDate > *project.TargetDate {
		return errors.New("Project start date must be on or before the target date")
	}
	if project.Phase != nil && !slices.Contains([]string{"planned", "active", "completed"}, *project.Phase) {
		return errors.New("Project phase must be planned, active, or completed")
	}
	if !slices.Contains(Colors, project.Color) {
		return errors.New("Project color must be in the palette")
	}
	return nil
}
func ValidateFilter(filter Filter) error {
	for _, field := range []struct {
		name            string
		values, allowed []string
	}{
		{"category", filter.Category, Categories}, {"type", filter.Type, Types}, {"priority", filter.Priority, Priorities}, {"surface", filter.Surface, Surfaces},
		{"assigneeKind", filter.AssigneeKind, []string{"person", "agent"}},
		{"run", filter.Run, []string{"active", "stalled", "none"}},
		{"request", filter.Request, []string{"open", "mine"}},
	} {
		for _, value := range field.values {
			if !slices.Contains(field.allowed, value) {
				return fmt.Errorf("Invalid %s filter", field.name)
			}
		}
	}
	for _, ids := range [][]string{filter.Status, filter.Label, filter.Agent} {
		for _, id := range ids {
			if !ValidID(id) {
				return errors.New("Filter contains an invalid resource ID")
			}
		}
	}
	for _, id := range filter.Project {
		if id != "none" && !ValidID(id) {
			return errors.New("Invalid project filter")
		}
	}
	for _, id := range filter.Team {
		if id != "none" && !ValidID(id) {
			return &FieldError{Path: "filter.team", Message: "Team filter must contain team IDs or none"}
		}
	}
	for _, id := range filter.Milestone {
		if id != "none" && !ValidID(id) {
			return &FieldError{Path: "filter.milestone", Message: "Milestone filter must contain milestone IDs or none"}
		}
	}
	for _, id := range filter.Sprint {
		if id != "none" && id != "active" && !ValidID(id) {
			return &FieldError{Path: "filter.sprint", Message: "Sprint filter must contain sprint IDs, active, or none"}
		}
	}
	for _, field := range []struct {
		name string
		ids  []string
	}{{"epic", filter.Epic}, {"story", filter.Story}} {
		for _, id := range field.ids {
			if id != "none" && !ValidID(id) {
				return &FieldError{Path: "filter." + field.name, Message: "Filter must contain issue IDs or none"}
			}
		}
	}
	if len(filter.Reporter) > 20 {
		return &FieldError{Path: "filter.reporter", Message: "Reporter filter must contain at most 20 entries"}
	}
	for _, sub := range filter.Reporter {
		if !Text(sub, 1, 4096) {
			return &FieldError{Path: "filter.reporter", Message: "Filter values must contain 1 to 4096 characters"}
		}
		if sub == "none" {
			return &FieldError{Path: "filter.reporter", Message: "Reporter filter does not support none"}
		}
	}
	for _, values := range [][]string{filter.Assignee, filter.Environment} {
		for _, value := range values {
			if !Text(value, 1, 4096) {
				return errors.New("Filter values must contain 1 to 4096 characters")
			}
		}
	}
	if filter.Parent != "" && filter.Parent != "none" && !ValidID(filter.Parent) {
		return errors.New("Invalid parent filter")
	}
	if filter.CreatedAfter != "" {
		if _, err := time.Parse(time.RFC3339, filter.CreatedAfter); err != nil {
			return errors.New("createdAfter must be RFC3339")
		}
	}
	if !Text(filter.Q, 0, 4096) {
		return errors.New("Search text must be at most 4096 characters")
	}
	return nil
}
func ValidSort(sort Sort) bool {
	return sort == SortUpdated || sort == SortCreated || sort == SortPriority || sort == SortNumber || sort == SortEstimate
}
func ValidateView(view View) error {
	if !Text(view.Name, 1, 60) {
		return errors.New("View name must contain 1 to 60 characters")
	}
	if view.Layout != "list" && view.Layout != "board" {
		return errors.New("Layout must be list or board")
	}
	if view.GroupBy != "none" && view.GroupBy != "epic" && view.GroupBy != "story" && view.GroupBy != "sprint" {
		return &FieldError{Path: "groupBy", Message: "Group by must be none, epic, story, or sprint"}
	}
	if !ValidSort(view.Sort) {
		return errors.New("Invalid sort")
	}
	return ValidateFilter(view.Filter)
}

// AttachmentMaxBytes bounds one attachment; the store's CHECK (migration 015)
// and the SPA's ATTACHMENT_MAX_BYTES carry the same value.
const AttachmentMaxBytes = 10 << 20

func ValidateAttachment(filename, mediaType string, size int) error {
	if !Text(filename, 1, 200) || strings.ContainsAny(filename, "\r\n\x00") {
		return errors.New("Invalid attachment filename")
	}
	if !slices.Contains([]string{"image/png", "image/jpeg", "image/webp", "text/plain", "application/json"}, mediaType) {
		return errors.New("Unsupported attachment media type")
	}
	if size < 1 || size > AttachmentMaxBytes {
		return errors.New("Attachment must contain 1 byte to 10 MiB")
	}
	return nil
}
