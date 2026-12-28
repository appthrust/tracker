package domain

import (
	"strings"
	"unicode/utf8"
)

type Milestone struct {
	ID          string   `json:"id"`
	ProjectID   string   `json:"projectId"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	TargetDate  *string  `json:"targetDate"`
	Progress    Progress `json:"progress"`
	IssueCount  int      `json:"issueCount"`
}

func ValidateMilestone(item Milestone) error {
	if !Text(item.Name, 1, 100) || strings.ContainsRune(item.Name, '\x00') {
		return &FieldError{Path: "name", Message: "Milestone name must contain 1 to 100 characters"}
	}
	if len(item.Description) > 4096 || !utf8.ValidString(item.Description) || strings.ContainsRune(item.Description, '\x00') {
		return &FieldError{Path: "description", Message: "Milestone description must be valid UTF-8 text without NUL and at most 4096 bytes"}
	}
	if !validTargetDate(item.TargetDate) {
		return &FieldError{Path: "targetDate", Message: "Milestone target date must be YYYY-MM-DD with a year from 0001 to 9999"}
	}
	return nil
}
