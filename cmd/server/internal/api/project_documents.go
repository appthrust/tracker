package api

import (
	"bytes"
	"encoding/json"
	"net/url"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/appthrust/tracker/cmd/server/internal/domain"
	"github.com/appthrust/tracker/cmd/server/internal/store"
)

func (a *API) projectDocuments(s *request) (any, int, error) {
	list, err := s.tx.ProjectDocuments(s.r.PathValue("id"))
	return items[domain.ProjectDocumentSummary]{list}, 200, err
}

func (a *API) projectDocumentGet(s *request) (any, int, error) {
	item, err := s.tx.ProjectDocument(s.r.PathValue("id"), s.r.PathValue("documentId"), nil)
	return item, 200, err
}

func (a *API) projectDocumentCreate(s *request) (any, int, error) {
	var input store.ProjectDocumentCreate
	if err := decode(s, &documentInput{&input}); err != nil {
		return nil, 0, err
	}
	item, err := s.tx.CreateProjectDocument(s.r.PathValue("id"), input, s.actor)
	return item, 201, err
}

func (a *API) projectDocumentPatch(s *request) (any, int, error) {
	var input store.ProjectDocumentPatch
	if err := decode(s, &documentInput{&input}); err != nil {
		return nil, 0, err
	}
	item, err := s.tx.PatchProjectDocument(s.r.PathValue("id"), s.r.PathValue("documentId"), input, s.actor)
	return item, 200, err
}

// encoding/json silently substitutes U+FFFD for malformed UTF-8 or unpaired
// surrogate escapes. Check the original, syntactically valid JSON before that
// substitution could become part of an immutable revision.
type documentInput struct{ target any }

func (d *documentInput) UnmarshalJSON(data []byte) error {
	if !utf8.Valid(data) || !pairedDocumentEscapes(data) {
		return invalid("Document text must be valid UTF-8")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	return decoder.Decode(d.target)
}

func pairedDocumentEscapes(data []byte) bool {
	for {
		i := bytes.IndexByte(data, '\\')
		if i < 0 {
			return true
		}
		if data[i+1] != 'u' {
			data = data[i+2:]
			continue
		}
		first, _ := strconv.ParseUint(string(data[i+2:i+6]), 16, 16)
		data = data[i+6:]
		if !utf16.IsSurrogate(rune(first)) {
			continue
		}
		if len(data) < 6 || !bytes.HasPrefix(data, []byte(`\u`)) {
			return false
		}
		second, _ := strconv.ParseUint(string(data[2:6]), 16, 16)
		if utf16.DecodeRune(rune(first), rune(second)) == utf8.RuneError {
			return false
		}
		data = data[6:]
	}
}

func documentRevisionNumber(field, raw string) (int64, error) {
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || raw[0] < '1' || raw[0] > '9' {
		n = 0
	}
	return n, domain.ValidateDocumentRevision(field, n)
}

func (a *API) projectDocumentRevisions(s *request) (any, int, error) {
	query, err := url.ParseQuery(s.r.URL.RawQuery)
	if err != nil || len(query["before"]) > 1 {
		return nil, 0, invalid("before must be a positive integer")
	}
	var before *int64
	if query.Has("before") {
		n, err := documentRevisionNumber("before", query.Get("before"))
		if err != nil {
			return nil, 0, err
		}
		before = &n
	}
	page, err := s.tx.ProjectDocumentRevisions(s.r.PathValue("id"), s.r.PathValue("documentId"), before)
	return page, 200, err
}

func (a *API) projectDocumentRevision(s *request) (any, int, error) {
	revision, err := documentRevisionNumber("revision", s.r.PathValue("revision"))
	if err != nil {
		return nil, 0, err
	}
	item, err := s.tx.ProjectDocument(s.r.PathValue("id"), s.r.PathValue("documentId"), &revision)
	return item, 200, err
}
