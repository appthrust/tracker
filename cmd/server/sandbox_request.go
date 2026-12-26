package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/store"
)

func privateRequest(r *http.Request) bool {
	if r.URL.RawQuery != "" || r.URL.ForceQuery || r.URL.RawPath != "" || r.URL.IsAbs() ||
		len(r.Trailer) != 0 || len(r.Header.Values("Content-Encoding")) != 0 ||
		len(r.Header.Values("Content-Type")) != 1 || r.Header.Get("Content-Type") != "application/json" {
		return false
	}
	for key := range r.Header {
		switch key {
		case "Authorization", "Cookie", "Dpop", "Proxy-Authorization", "X-Http-Method-Override":
			return false
		case "X-Tracker-Project", "X-Tracker-Assignment", "X-Tracker-Pod", "X-Tracker-Request":
		default:
			if strings.HasPrefix(key, "X-Tracker-") {
				return false
			}
		}
	}
	return true
}

// Decode exactly the fields for this verb, not the union of inputs for all
// verbs. encoding/json's default struct decoder also accepts case aliases,
// duplicate fields and null for scalars. Only a flat object is valid here.
func delegatedRequest(w http.ResponseWriter, r *http.Request, a *ergorun.Admission) (string, store.SandboxInput, bool) {
	var in store.SandboxInput
	op, found := strings.CutPrefix(r.URL.EscapedPath(), "/v1/")
	if !found {
		return "", in, false
	}
	if op == "assignment" || op == "authorize" {
		return sandboxRequest(w, r)
	}
	if r.Method != http.MethodPost {
		return "", in, false
	}
	limit := int64(128 << 10)
	var fields map[string]any
	switch op {
	case "admit-inference":
		limit = 4096
		fields = map[string]any{"approvalID": &a.ApprovalID, "bindingUID": &a.BindingUID, "templateUID": &a.TemplateUID,
			"memberUID": &a.MemberUID, "model": &a.Model, "inputSHA256": &a.InputSHA256, "inputBytes": &a.InputBytes}
	case "comments":
		fields = map[string]any{"body": &in.Body}
	case "heartbeat":
		fields = map[string]any{"note": &in.Note}
	case "requests":
		fields = map[string]any{"kind": &in.Kind, "title": &in.Title, "body": &in.Body, "options": &in.Options}
	case "finish":
		fields = map[string]any{"outcome": &in.Outcome, "summary": &in.Summary}
	default:
		return "", in, false
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, limit))
	if err != nil || len(r.Trailer) != 0 || !utf8.Valid(data) {
		return "", in, false
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return "", in, false
	}
	for dec.More() {
		t, err := dec.Token()
		key, ok := t.(string)
		if err != nil || !ok || fields[key] == nil {
			return "", in, false
		}
		var raw json.RawMessage
		if dec.Decode(&raw) != nil || bytes.Equal(raw, []byte("null")) || json.Unmarshal(raw, fields[key]) != nil {
			return "", in, false
		}
		delete(fields, key)
	}
	if t, err := dec.Token(); err != nil || t != json.Delim('}') {
		return "", in, false
	}
	if _, err := dec.Token(); err != io.EOF {
		return "", in, false
	}
	switch op {
	case "admit-inference", "comments":
		return op, in, len(fields) == 0
	case "requests":
		return op, in, fields["kind"] == nil && fields["title"] == nil
	case "finish":
		return op, in, fields["outcome"] == nil
	default:
		return op, in, true
	}
}
