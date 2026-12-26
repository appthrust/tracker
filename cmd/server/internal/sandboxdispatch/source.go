package sandboxdispatch

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/server/internal/store"
)

// Source owns no Platform credential. Jobs are leased in the store. Live
// observations, unlike jobs, must return to this exact process and request.
// The private Service must route to one active Tracker backend per approval.
type Source struct {
	db      *store.Store
	pins    pins
	waiting chan *observation
	polls   chan struct{}
	mu      sync.Mutex
	pending map[string]*observation
}

type observation struct {
	check  challenge
	ctx    context.Context
	result chan bool
	peer   [sha256.Size]byte
}

func NewSource(db *store.Store) *Source {
	p := db.Ergo
	return &Source{
		db: db, pins: pins{
			Project: p.ExecutionProjectID, Source: p.SourceProjectID, Installation: p.InstallationUID, Approval: p.ApprovalID,
			ProjectUID: p.ExecutionProjectUID, SourceUID: p.SourceProjectUID, MemberUID: p.MemberUID, BindingUID: p.BindingUID, TemplateUID: p.TemplateUID,
		},
		waiting: make(chan *observation), polls: make(chan struct{}, 8), pending: make(map[string]*observation),
	}
}

func (s *Source) Draining() bool {
	return s.db.Ergo.Drain || !time.Now().Before(s.db.Ergo.ExpiresAt) || s.db.ErgoDraining != nil && s.db.ErgoDraining()
}

// Live performs one rendezvous with a waiting dispatcher, never a cache
// lookup. Both waiting for a poll and waiting for the answer share a deadline.
func (s *Source) Live(ctx context.Context, target store.SandboxInstance, caller store.SandboxCaller) bool {
	if ctx.Err() != nil || !validInstance(target) || target.AssignmentID != caller.AssignmentID ||
		caller.PodUID == "" || caller.RequestID == "" || !time.Now().Before(target.ExpiresAt) || s.Draining() {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, LiveTimeout)
	defer cancel()
	until, _ := ctx.Deadline()
	target.ExpiresAt = target.ExpiresAt.UTC()
	id := rand.Text()
	obs := &observation{
		check: challenge{Pins: s.pins, Nonce: id, Caller: caller, Target: target, Until: until.UTC()},
		ctx:   ctx, result: make(chan bool, 1),
	}
	s.mu.Lock()
	if len(s.pending) >= 32 {
		s.mu.Unlock()
		return false
	}
	s.pending[id] = obs
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.pending, id)
		s.mu.Unlock()
	}()
	select {
	case <-ctx.Done():
		return false
	case s.waiting <- obs:
	}
	select {
	case <-ctx.Done():
		return false
	case ok := <-obs.result:
		return ok && ctx.Err() == nil && time.Now().Before(until) && !s.Draining()
	}
}

func (s *Source) poll(ctx context.Context, peer [sha256.Size]byte) *challenge {
	select {
	case s.polls <- struct{}{}:
		defer func() { <-s.polls }()
	default:
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, pollWait)
	defer cancel()
	select {
	case <-ctx.Done():
		return nil
	case obs := <-s.waiting:
		if obs.ctx.Err() != nil || ctx.Err() != nil || s.Draining() {
			return nil
		}
		s.mu.Lock()
		obs.peer = peer
		s.mu.Unlock()
		return &obs.check
	}
}

func (s *Source) reply(in proof, peer [sha256.Size]byte) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	obs := s.pending[in.Challenge.Nonce]
	if obs == nil || obs.peer != peer || obs.check != in.Challenge || obs.ctx.Err() != nil || !time.Now().Before(obs.check.Until) {
		return false
	}
	delete(s.pending, obs.check.Nonce)
	obs.result <- in.Live
	return true
}

func (s *Source) claim(ctx context.Context) (*lease, error) {
	var job store.SandboxJob
	err := s.db.InWorkspace(ctx, s.pins.Source, true, func(tx *store.Tx) error {
		var err error
		job, err = tx.ClaimSandboxJob()
		return err
	})
	if err != nil || job.RunID == "" {
		return nil, err
	}
	if job.Action != store.SandboxDelete && !(job.Action == store.SandboxCreate && job.RecoverOnly) && s.Draining() {
		return nil, httpx.Forbidden()
	}
	return &lease{Pins: s.pins, Job: job}, nil
}

func (s *Source) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if VerifiedDNS(r.TLS) != "tracker-dispatch."+s.pins.Project+".internal" ||
		len(r.Header.Values("X-Tracker-Project")) != 1 || r.Header.Get("X-Tracker-Project") != s.pins.Project ||
		len(r.Header.Values("X-Tracker-Pod"))+len(r.Header.Values("X-Tracker-Assignment"))+len(r.Header.Values("X-Tracker-Request")) != 0 {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if r.Method != http.MethodPost || r.URL.RawQuery != "" || r.URL.ForceQuery || r.ContentLength <= 0 || r.ContentLength > messageLimit {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	var err error
	switch path := r.URL.EscapedPath(); path {
	case claimPath, pollPath:
		var p pins
		if !readMessage(r.Body, &p) || p != s.pins {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		if path == pollPath {
			if check := s.poll(r.Context(), sha256.Sum256(r.TLS.PeerCertificates[0].Raw)); check != nil {
				sendMessage(w, check)
				return
			}
		} else {
			var next *lease
			ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
			defer cancel()
			next, err = s.claim(ctx)
			if next != nil {
				sendMessage(w, next)
				return
			}
		}
	case completePath:
		var in completion
		if !readMessage(r.Body, &in) || !in.valid(s.pins) {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
		defer cancel()
		err = s.db.InWorkspace(ctx, s.pins.Source, true, func(tx *store.Tx) error {
			return tx.CompleteSandboxJob(in.Lease.Job, in.Instance, in.Result)
		})
	case replyPath:
		var in proof
		if !readMessage(r.Body, &in) || in.Challenge.Pins != s.pins || r.Context().Err() != nil ||
			!s.reply(in, sha256.Sum256(r.TLS.PeerCertificates[0].Raw)) {
			w.WriteHeader(http.StatusForbidden)
			return
		}
	default:
		w.WriteHeader(http.StatusForbidden)
		return
	}
	if err != nil {
		var denied *httpx.Error
		if errors.As(err, &denied) && denied.Status >= 400 && denied.Status < 500 {
			w.WriteHeader(denied.Status)
		} else {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func sendMessage(w http.ResponseWriter, value any) {
	data, err := json.Marshal(value)
	if err != nil || len(data) > messageLimit {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write(data)
}
