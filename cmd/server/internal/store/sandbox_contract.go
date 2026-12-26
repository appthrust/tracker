package store

import "time"

// SandboxJob is the next leased operation for a managed Run. Claim fences late
// workers; no credential or issue content belongs in this record.
type SandboxJob struct {
	RunID, Claim, Action string
	ClaimUntil           time.Time
	// RecoverOnly never authorizes creating an instance after revocation.
	RecoverOnly bool
	Sandbox     SandboxInstance
}

const (
	SandboxCreate = "create"
	SandboxExec   = "exec"
	SandboxDelete = "delete"
)

// SandboxInstance identifies the incarnation created by the dispatcher.
type SandboxInstance struct {
	ID, AssignmentID string
	ExpiresAt        time.Time
}

// SandboxCaller comes exclusively from the authenticated runtime gateway.
type SandboxCaller struct {
	AssignmentID, PodUID, RequestID string
}

// SandboxInput deliberately has no target fields. Only the current Run selects
// the issue, agent, delegator and review policy.
type SandboxInput struct {
	Body    string   `json:"body,omitempty"`
	Note    *string  `json:"note,omitempty"`
	Kind    string   `json:"kind,omitempty"`
	Title   string   `json:"title,omitempty"`
	Options []string `json:"options,omitempty"`
	Outcome string   `json:"outcome,omitempty"`
	Summary string   `json:"summary,omitempty"`
}
