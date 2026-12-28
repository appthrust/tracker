package domain

import (
	"strings"
	"time"
	"unicode/utf8"
)

type ProjectDocumentSummary struct {
	ID        string    `json:"id"`
	ProjectID string    `json:"projectId"`
	Title     string    `json:"title"`
	Kind      string    `json:"kind"`
	Revision  int64     `json:"revision"`
	Archived  bool      `json:"archived"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
	Author    Person    `json:"author"`
	Editor    Person    `json:"editor"`
}

type ProjectDocument struct {
	ProjectDocumentSummary
	Body string `json:"body"`
}

func ValidateProjectDocument(item ProjectDocument) error {
	if !Text(item.Title, 1, 160) || strings.ContainsRune(item.Title, '\x00') {
		return &FieldError{Path: "title", Message: "Document title must contain 1 to 160 characters"}
	}
	switch item.Kind {
	case "design", "decision", "note":
	default:
		return &FieldError{Path: "kind", Message: "Kind must be design, decision, or note"}
	}
	if len(item.Body) > 65536 || strings.TrimSpace(item.Body) == "" || !utf8.ValidString(item.Body) || strings.ContainsRune(item.Body, '\x00') {
		return &FieldError{Path: "body", Message: "Document body must be nonblank UTF-8 text without NUL and at most 65536 bytes"}
	}
	return nil
}

func ValidateDocumentRevision(field string, revision int64) error {
	// Revision numbers must round-trip exactly through a JavaScript number.
	if revision < 1 || revision > 1<<53-1 {
		return &FieldError{Path: field, Message: field + " must be a positive integer"}
	}
	return nil
}
