// Package domain defines Tracker's pure values and invariants. It performs no I/O.
package domain

import (
	"encoding/json"
	"errors"
	"time"
)

type Person struct {
	Sub        string         `json:"sub"`
	Name       string         `json:"name"`
	AvatarURL  string         `json:"avatarUrl,omitempty"`
	Email      string         `json:"email,omitempty"`
	ProfileURL string         `json:"profileUrl,omitempty"`
	Agent      *AgentIdentity `json:"agent,omitempty"`
}
type Actor struct {
	Person
	Role    string
	Kind    string
	AgentID string
	Key     bool
	Scopes  []string
}
type Workspace struct {
	ID                string    `json:"id"`
	Key               string    `json:"key"`
	Name              string    `json:"name"`
	IssueCount        int       `json:"issueCount"`
	SprintLengthWeeks int       `json:"sprintLengthWeeks"`
	Timezone          string    `json:"timezone"`
	AgentCompletion   string    `json:"agentCompletion"`
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`
}
type Status struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"`
	Position int    `json:"position"`
	Color    string `json:"color"`
}
type Label struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
}
type Team struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	Description    string `json:"description"`
	CreatorSub     string `json:"creatorSub"`
	Archived       bool   `json:"archived"`
	Joined         bool   `json:"joined"`
	MemberCount    int    `json:"memberCount"`
	OpenIssueCount int    `json:"openIssueCount"`
}
type Project struct {
	ID             string     `json:"id"`
	Name           string     `json:"name"`
	Description    string     `json:"description"`
	Outcome        string     `json:"outcome"`
	StartDate      *string    `json:"startDate"`
	TargetDate     *string    `json:"targetDate"`
	DocumentCount  int        `json:"documentCount"`
	Phase          *string    `json:"phase"`
	Lead           *Person    `json:"lead"`
	TeamIDs        []string   `json:"teamIds"`
	Health         *string    `json:"health"`
	LastUpdateAt   *time.Time `json:"lastUpdateAt"`
	Progress       Progress   `json:"progress"`
	Color          string     `json:"color"`
	Archived       bool       `json:"archived"`
	IssueCount     int        `json:"issueCount"`
	OpenIssueCount int        `json:"openIssueCount"`
	CreatedAt      time.Time  `json:"createdAt"`
	UpdatedAt      time.Time  `json:"updatedAt"`
}
type TimelineMarker struct {
	ID         string `json:"id"`
	ProjectID  string `json:"projectId"`
	Name       string `json:"name"`
	TargetDate string `json:"targetDate"`
}
type Report struct {
	Environment string `json:"environment"`
	Surface     string `json:"surface"`
	Version     string `json:"version,omitempty"`
	Steps       string `json:"steps,omitempty"`
	Expected    string `json:"expected,omitempty"`
	Actual      string `json:"actual,omitempty"`
}
type IssueRef struct {
	ID         string `json:"id"`
	Identifier string `json:"identifier"`
	Title      string `json:"title"`
	StatusID   string `json:"statusId"`
}
type Progress struct {
	Total     int            `json:"total"`
	Completed int            `json:"completed"`
	Points    ProgressPoints `json:"points"`
}
type ProgressPoints struct {
	Total     int `json:"total"`
	Completed int `json:"completed"`
}
type IssueSummary struct {
	ID               string     `json:"id"`
	Identifier       string     `json:"identifier"`
	Number           int64      `json:"number"`
	Title            string     `json:"title"`
	Type             string     `json:"type"`
	Priority         string     `json:"priority"`
	StatusID         string     `json:"statusId"`
	Assignee         *Person    `json:"assignee"`
	Reporter         Person     `json:"reporter"`
	Delegator        *Person    `json:"delegator"`
	ActiveRun        *Run       `json:"activeRun"`
	OpenRequestCount int        `json:"openRequestCount"`
	LabelIDs         []string   `json:"labelIds"`
	ProjectID        *string    `json:"projectId"`
	TeamID           *string    `json:"teamId"`
	MilestoneID      *string    `json:"milestoneId"`
	Estimate         *string    `json:"estimate"`
	Sprint           *SprintRef `json:"sprint"`
	Parent           *IssueRef  `json:"parent"`
	Epic             *IssueRef  `json:"epic"`
	Story            *IssueRef  `json:"story"`
	Progress         *Progress  `json:"progress"`
	DueOn            *string    `json:"dueOn"`
	Report           *Report    `json:"report"`
	CommentCount     int        `json:"commentCount"`
	AttachmentCount  int        `json:"attachmentCount"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
	CompletedAt      *time.Time `json:"completedAt"`
}
type IssueGroupSummary struct {
	Key      string         `json:"key"`
	Header   *IssueSummary  `json:"header"`
	Count    int            `json:"count"`
	ByStatus map[string]int `json:"byStatus"`
	Progress Progress       `json:"progress"`
}
type Issue struct {
	IssueSummary
	Description string     `json:"description"`
	Children    []IssueRef `json:"children"`
	Blocks      []IssueRef `json:"blocks"`
	BlockedBy   []IssueRef `json:"blockedBy"`
}
type Comment struct {
	ID        string     `json:"id"`
	IssueID   string     `json:"issueId"`
	Author    Person     `json:"author"`
	Body      string     `json:"body"`
	Mentions  []Person   `json:"mentions"`
	CreatedAt time.Time  `json:"createdAt"`
	EditedAt  *time.Time `json:"editedAt"`
}
type Attachment struct {
	ID        string    `json:"id"`
	IssueID   string    `json:"issueId"`
	Filename  string    `json:"filename"`
	MediaType string    `json:"mediaType"`
	Size      int       `json:"size"`
	URL       string    `json:"url"`
	Uploader  Person    `json:"uploader"`
	CreatedAt time.Time `json:"createdAt"`
}
type Activity struct {
	ID        string    `json:"id"`
	IssueID   string    `json:"issueId"`
	Actor     Person    `json:"actor"`
	Field     string    `json:"field"`
	From      any       `json:"from"`
	To        any       `json:"to"`
	CreatedAt time.Time `json:"createdAt"`
}
type TimelineItem struct {
	Kind     string    `json:"kind"`
	Activity *Activity `json:"activity,omitempty"`
	Comment  *Comment  `json:"comment,omitempty"`
	Run      *Run      `json:"run,omitempty"`
	Request  *Request  `json:"request,omitempty"`
}

// IDFilter accepts IDs or "none". Null must not broaden a saved queue.
type IDFilter []string

func (f *IDFilter) UnmarshalJSON(data []byte) error {
	if string(data) == "null" {
		return errors.New("ID filter must be an array")
	}
	return json.Unmarshal(data, (*[]string)(f))
}

type Filter struct {
	Status       []string `json:"status,omitempty"`
	Category     []string `json:"category,omitempty"`
	Assignee     []string `json:"assignee,omitempty"`
	Reporter     []string `json:"reporter,omitempty"`
	AssigneeKind []string `json:"assigneeKind,omitempty"`
	Agent        []string `json:"agent,omitempty"`
	Run          []string `json:"run,omitempty"`
	Request      []string `json:"request,omitempty"`
	Label        []string `json:"label,omitempty"`
	Project      []string `json:"project,omitempty"`
	Team         IDFilter `json:"team,omitempty"`
	Milestone    IDFilter `json:"milestone,omitempty"`
	Sprint       []string `json:"sprint,omitempty"`
	Epic         []string `json:"epic,omitempty"`
	Story        []string `json:"story,omitempty"`
	Type         []string `json:"type,omitempty"`
	Priority     []string `json:"priority,omitempty"`
	Q            string   `json:"q,omitempty"`
	CreatedAfter string   `json:"createdAfter,omitempty"`
	Environment  []string `json:"environment,omitempty"`
	Surface      []string `json:"surface,omitempty"`
	Parent       string   `json:"parent,omitempty"`
}
type Sort string

const (
	SortUpdated  Sort = "updated"
	SortCreated  Sort = "created"
	SortPriority Sort = "priority"
	SortNumber   Sort = "number"
	SortEstimate Sort = "estimate"
)

type View struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Owner     Person    `json:"owner"`
	Shared    bool      `json:"shared"`
	Layout    string    `json:"layout"`
	GroupBy   string    `json:"groupBy"`
	Filter    Filter    `json:"filter"`
	Sort      Sort      `json:"sort"`
	Position  int       `json:"position"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type Tally struct {
	ScopePoints int `json:"scopePoints"`
	ScopeIssues int `json:"scopeIssues"`
	DonePoints  int `json:"donePoints"`
	DoneIssues  int `json:"doneIssues"`
}
type SprintRef struct {
	ID     string `json:"id"`
	Number int64  `json:"number"`
	Name   string `json:"name"`
	State  string `json:"state"`
}
type Sprint struct {
	SprintRef
	Goal        string     `json:"goal"`
	LengthWeeks int        `json:"lengthWeeks"`
	StartsOn    string     `json:"startsOn"`
	EndsOn      string     `json:"endsOn"`
	StartedAt   *time.Time `json:"startedAt"`
	ClosedAt    *time.Time `json:"closedAt"`
	Current     Tally      `json:"current"`
	Commitment  *Tally     `json:"commitment"`
	CreatedAt   time.Time  `json:"createdAt"`
	UpdatedAt   time.Time  `json:"updatedAt"`
}
type BurndownPoint struct {
	Day       string  `json:"day"`
	Scope     *int    `json:"scope,omitempty"`
	Done      *int    `json:"done,omitempty"`
	Remaining *int    `json:"remaining,omitempty"`
	Ideal     float64 `json:"ideal"`
}

// BurndownResponse is the wire shape; Burndown is the pure calculation.
type BurndownResponse struct {
	Sprint SprintRef       `json:"sprint"`
	Unit   string          `json:"unit"`
	Today  string          `json:"today"`
	Points []BurndownPoint `json:"points"`
}
type VelocityEntry struct {
	Sprint      SprintRef `json:"sprint"`
	LengthWeeks int       `json:"lengthWeeks"`
	Committed   int       `json:"committed"`
	Completed   int       `json:"completed"`
}
type Velocity struct {
	Unit           string          `json:"unit"`
	Items          []VelocityEntry `json:"items"`
	AveragePerWeek *float64        `json:"averagePerWeek"`
}
