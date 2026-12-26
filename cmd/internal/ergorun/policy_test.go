package ergorun

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDisclosureBoundary(t *testing.T) {
	// Same externally calculated vector as the browser test. No whitespace
	// normalization is allowed between confirmation and backend dispatch.
	const digest = "b8cfd26c6ac8a7c24f1933fe1d2191ccd241701b10113bc0874e22773899839d"
	if Digest(Prompt("Synthetic check", "Check the sample input.")) != digest {
		t.Fatal("browser and tracker disagree on exact disclosure")
	}
	const raw = `{
		"sourceProjectID":"pj-source","executionProjectID":"pj-execution",
		"sourceProjectUID":"t","executionProjectUID":"e","approvalID":"trial-a",
		"bindingUID":"binding","memberUID":"member","templateUID":"template","installationUID":"installation",
		"agentHandle":"trial-agent","agentID":"01ARZ3NDEKTSV4RRFFQ69G5FAV","ownerSub":"owner","delegatorSub":"person",
		"expiresAt":"2026-12-26T00:00:00Z","model":"global.amazon.ergo-1.0","maxRuns":2,"maxInputBytes":4096,
		"budgetUSDMicros":50000,"maxCallUSDMicros":25000,"syntheticDataOnly":true,"allowGlobal":true,
		"approvedInputs":{"01ARZ3NDEKTSV4RRFFQ69G5FAW":"` + digest + `"}}`
	path := filepath.Join(t.TempDir(), "policy.json")
	read := func(input string) (*Policy, error) {
		t.Helper()
		if err := os.WriteFile(path, []byte(input), 0600); err != nil {
			t.Fatal(err)
		}
		return LoadPolicy(path)
	}
	if p, err := read(raw); err != nil || p.ApprovedInputs["01ARZ3NDEKTSV4RRFFQ69G5FAW"] != digest {
		t.Fatalf("cannot load approved inputs for a draining installation: %v", err)
	}
	for _, tc := range []struct{ name, before, after string }{
		{"no residency consent", `"allowGlobal":true,`, ``},
		{"real data", `"syntheticDataOnly":true`, `"syntheticDataOnly":false`},
		{"contradictory flags", `"allowGlobal":true`, `"AllowGlobal":false,"allowGlobal":true`},
		{"ambiguous input", `"approvedInputs":{`, `"approvedInputs":{"01ARZ3NDEKTSV4RRFFQ69G5FAW":"bad",`},
		{"unreviewed input", digest, "*"},
		{"same project", "pj-execution", "pj-source"},
		{"another provider", Model, "other"},
		{"fractional shortfall", `50000`, `49999`},
		{"overflow", `25000`, `9223372036854775807`},
		{"unbounded", `"maxRuns":2`, `"maxRuns":0`},
		{"unknown option", `"maxRuns":2`, `"maxRuns":2,"skipChecks":true`},
		{"trailing data", `}}`, `}} {}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := read(strings.Replace(raw, tc.before, tc.after, 1)); err == nil {
				t.Fatal("accepted unauthorized delegation")
			}
		})
	}
}
