package ergorun

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// Policy is a single installation's time-limited authorization, supplied by
// the custodian rather than the requesting user. Only hashes of reviewed
// synthetic inputs are accepted. A new allocation needs a fresh approval ID.
type Policy struct {
	ApprovalID          string            `json:"approvalID"`
	BindingUID          string            `json:"bindingUID"`
	TemplateUID         string            `json:"templateUID"`
	MemberUID           string            `json:"memberUID"`
	SourceProjectID     string            `json:"sourceProjectID"`
	SourceProjectUID    string            `json:"sourceProjectUID"`
	InstallationUID     string            `json:"installationUID"`
	ExecutionProjectID  string            `json:"executionProjectID"`
	ExecutionProjectUID string            `json:"executionProjectUID"`
	AgentHandle         string            `json:"agentHandle"`
	AgentID             string            `json:"agentID"`
	OwnerSub            string            `json:"ownerSub"`
	DelegatorSub        string            `json:"delegatorSub"`
	ExpiresAt           time.Time         `json:"expiresAt"`
	MaxRuns             int               `json:"maxRuns"`
	MaxInputBytes       int               `json:"maxInputBytes"`
	ApprovedInputs      map[string]string `json:"approvedInputs"`
	Drain               bool              `json:"drain"`
	Model               string            `json:"model"`
	SyntheticDataOnly   bool              `json:"syntheticDataOnly"`
	AllowGlobal         bool              `json:"allowGlobal"`
	BudgetUSDMicros     int64             `json:"budgetUSDMicros"`
	MaxCallUSDMicros    int64             `json:"maxCallUSDMicros"`
}

var (
	pinPattern     = regexp.MustCompile(`^[a-z0-9][-a-z0-9]{0,62}$`)
	projectPattern = regexp.MustCompile(`^pj-[a-z0-9]([-a-z0-9]{0,48}[a-z0-9])?$`)
	idPattern      = regexp.MustCompile(`^[0-7][0-9A-HJKMNP-TV-Z]{25}$`)
	digestPattern  = regexp.MustCompile(`^[a-f0-9]{64}$`)
	errPolicy      = errors.New("invalid Tracker Ergo disclosure policy")
)

// LoadPolicy deliberately accepts expired policies: the job runner must
// still be able to recover and delete old instances. Check time at each use.
func LoadPolicy(path string) (*Policy, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, errPolicy
	}
	defer f.Close()
	const limit = 64 << 10
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(data) > limit || !utf8.Valid(data) || !uniqueKeys(json.NewDecoder(bytes.NewReader(data))) {
		return nil, errPolicy
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	var p Policy
	if dec.Decode(&p) != nil || dec.Decode(new(any)) != io.EOF || !p.valid() {
		return nil, errPolicy
	}
	return &p, nil
}

func (p *Policy) valid() bool {
	// Reserve the custodian's worst-case cost (including all 8192 output
	// tokens) for every possible run. Never refund ambiguous requests.
	if !p.SyntheticDataOnly || !p.AllowGlobal || p.Model != Model || p.ExpiresAt.IsZero() ||
		p.MaxInputBytes < 1 || p.MaxInputBytes > 64<<10 || p.MaxRuns < 1 || p.MaxCallUSDMicros < 1 ||
		p.BudgetUSDMicros < 1 || int64(p.MaxRuns) > p.BudgetUSDMicros/p.MaxCallUSDMicros || len(p.ApprovedInputs) == 0 {
		return false
	}
	if !projectPattern.MatchString(p.SourceProjectID) || !projectPattern.MatchString(p.ExecutionProjectID) ||
		p.SourceProjectID == p.ExecutionProjectID || p.SourceProjectUID == p.ExecutionProjectUID || !idPattern.MatchString(p.AgentID) {
		return false
	}
	for _, pin := range []string{p.ApprovalID, p.BindingUID, p.TemplateUID, p.MemberUID, p.SourceProjectUID, p.ExecutionProjectUID, p.InstallationUID} {
		if !pinPattern.MatchString(pin) {
			return false
		}
	}
	for _, value := range []string{p.OwnerSub, p.DelegatorSub, p.AgentHandle} {
		if value == "" || strings.TrimSpace(value) != value || strings.HasPrefix(value, "agent:") || len(value) > 4096 {
			return false
		}
	}
	for issue, digest := range p.ApprovedInputs {
		if !idPattern.MatchString(issue) || !digestPattern.MatchString(digest) {
			return false
		}
	}
	return true
}

// Reject ambiguous duplicates, including case aliases accepted by encoding/json.
// Only the top-level object and its one map are valid containers here.
func uniqueKeys(dec *json.Decoder) bool {
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return false
	}
	seen := make(map[string]bool)
	for dec.More() {
		t, err := dec.Token()
		key, ok := t.(string)
		if err != nil || !ok || seen[strings.ToLower(key)] {
			return false
		}
		seen[strings.ToLower(key)] = true
		if strings.EqualFold(key, "approvedInputs") {
			if !uniqueKeys(dec) {
				return false
			}
		} else if value, err := dec.Token(); err != nil || value == nil {
			return false
		} else if _, nested := value.(json.Delim); nested {
			return false
		}
	}
	t, err := dec.Token()
	return err == nil && t == json.Delim('}')
}
