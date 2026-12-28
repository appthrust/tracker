package domain

import (
	"strings"
	"time"
	"unicode/utf8"
)

type ProjectUpdate struct {
	ID        string    `json:"id"`
	ProjectID string    `json:"projectId"`
	Author    Person    `json:"author"`
	Health    string    `json:"health"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"createdAt"`
}

func ValidateProjectLead(sub string) error {
	if !Text(sub, 1, 4096) || strings.ContainsRune(sub, '\x00') || ActorKind(strings.TrimSpace(sub)) != "person" {
		return &FieldError{Path: "leadSub", Message: "Project lead must be a person"}
	}
	return nil
}

func ValidateProjectUpdate(health, body string) error {
	switch health {
	case "on_track", "at_risk", "off_track":
	default:
		return &FieldError{Path: "health", Message: "Health must be on_track, at_risk, or off_track"}
	}
	if len(body) > 8192 || strings.TrimSpace(body) == "" || !utf8.ValidString(body) || strings.ContainsRune(body, '\x00') {
		return &FieldError{Path: "body", Message: "Report body must be nonblank UTF-8 text without NUL and at most 8192 bytes"}
	}
	return nil
}
