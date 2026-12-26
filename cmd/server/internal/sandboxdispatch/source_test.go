package sandboxdispatch

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/store"
	"github.com/oklog/ulid/v2"
	"github.com/stretchr/testify/require"
)

func approvedPolicy() *ergorun.Policy {
	return &ergorun.Policy{
		ApprovalID: "approval", InstallationUID: "installation", SourceProjectID: "pj-source", SourceProjectUID: "source",
		ExecutionProjectID: "pj-test", ExecutionProjectUID: "execution", MemberUID: "member", BindingUID: "binding", TemplateUID: "template",
		AgentHandle: "astra", OwnerSub: "pat", DelegatorSub: "pat", ExpiresAt: time.Now().Add(time.Hour),
		Model: ergorun.Model, SyntheticDataOnly: true, AllowGlobal: true, MaxRuns: 1, MaxInputBytes: 4096,
		BudgetUSDMicros: 100, MaxCallUSDMicros: 100,
	}
}

func TestLiveCheckIsLocalBoundAndSingleUse(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		db := &store.Store{Ergo: approvedPolicy()}
		s := NewSource(db)
		peer := sha256.Sum256([]byte("dispatcher"))
		target, _ := fixture()
		caller := store.SandboxCaller{AssignmentID: target.AssignmentID, PodUID: "pod", RequestID: rand.Text()}
		start := func(ctx context.Context) (*challenge, <-chan bool) {
			done := make(chan bool, 1)
			go func() { done <- s.Live(ctx, target, caller) }()
			check := s.poll(ctx, peer)
			require.NotNil(t, check)
			return check, done
		}
		check, result := start(t.Context())
		valid := proof{Challenge: *check, Live: true}
		require.False(t, NewSource(db).reply(valid, peer), "a different source process did not issue this challenge")
		require.False(t, s.reply(valid, sha256.Sum256([]byte("other"))))
		for _, alter := range []func(*challenge){
			func(c *challenge) { c.Caller.PodUID = "replacement" },
			func(c *challenge) { c.Caller.RequestID = rand.Text() },
			func(c *challenge) { c.Target.AssignmentID = strings.Repeat("b", 64) },
			func(c *challenge) { c.Target.ID = "sbx-other" },
			func(c *challenge) { c.Pins.Approval = "replaced" },
		} {
			wrong := valid
			alter(&wrong.Challenge)
			require.False(t, s.reply(wrong, peer))
		}
		require.True(t, s.reply(valid, peer))
		require.False(t, s.reply(valid, peer))
		require.True(t, <-result)

		ctx, cancel := context.WithCancel(t.Context())
		check, result = start(ctx)
		require.NotEqual(t, valid.Challenge.Nonce, check.Nonce)
		require.False(t, s.reply(valid, peer))
		cancel()
		require.False(t, <-result)
		require.False(t, s.reply(proof{Challenge: *check, Live: true}, peer))
		check, result = start(t.Context())
		require.False(t, <-result, "claimed but unanswered")
		require.False(t, s.reply(proof{Challenge: *check, Live: true}, peer))
		require.False(t, s.Live(t.Context(), target, caller), "no poll")
		require.Empty(t, s.pending)
	})
}

func TestLeaseRejectsStaleWrongOrExtendedMessages(t *testing.T) {
	now := time.Now().UTC()
	p := NewSource(&store.Store{Ergo: approvedPolicy()}).pins
	l := lease{Pins: p, Job: store.SandboxJob{Action: store.SandboxCreate, RunID: ulid.Make().String(), Claim: ulid.Make().String(), ClaimUntil: now.Add(time.Minute)}}
	require.True(t, l.valid(p, now))
	require.False(t, l.valid(p, l.Job.ClaimUntil))
	wrong := p
	wrong.Source = "pj-other"
	require.False(t, l.valid(wrong, now))
	data, err := json.Marshal(l)
	require.NoError(t, err)
	for _, extra := range []string{`"Action":"exec",`, `"command":["/other"],`, `"Origin":"https://other.test",`, `"action":"create",`} {
		changed := strings.Replace(string(data), `"Action":`, extra+`"Action":`, 1)
		require.False(t, readMessage(strings.NewReader(changed), new(lease)))
	}
}
