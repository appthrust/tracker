package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/sandboxdispatch"
	"github.com/appthrust/tracker/cmd/server/internal/store"
)

// Only the private listener trusts gateway assertions. The public Tracker mux
// (including its access-key and browser authentication) never mounts this API.
type sandboxConfig struct {
	project, handle, listen string
	tlsConfig               *tls.Config
	client                  *sandboxdispatch.Client
	gate                    *policyGate
}

var (
	agentHandle  = regexp.MustCompile(`^[a-z][a-z0-9-]{1,30}$`)
	assignmentID = regexp.MustCompile(`^[0-9a-f]{64}$`)
	podUID       = regexp.MustCompile(`^[a-zA-Z0-9-]{1,64}$`)
	requestID    = regexp.MustCompile(`^[A-Z2-7]{26,64}$`)
)

func sandboxFromEnv(origin, project string) (*sandboxConfig, error) {
	handle := os.Getenv("TRACKER_SANDBOX_AGENT")
	gate, err := sourcePolicy(project, handle)
	if err != nil {
		return nil, err
	}
	if handle == "" {
		return nil, nil
	}
	if !agentHandle.MatchString(handle) || project == "" {
		return nil, errors.New("invalid Tracker Sandbox agent or project")
	}
	s := &sandboxConfig{project: project, handle: handle, gate: gate, listen: os.Getenv("TRACKER_SANDBOX_LISTEN")}
	if s.listen == "" {
		s.listen = ":9443"
	}
	if gate == nil {
		s.client, err = sandboxdispatch.New(origin, project, os.Getenv("TRACKER_SANDBOX_TEMPLATE"), os.Getenv("TRACKER_SANDBOX_TOKEN_FILE"))
		if err != nil {
			return nil, err
		}
	}
	s.tlsConfig, err = s.loadTLS()
	if err != nil {
		return nil, err
	}
	if gate != nil {
		s.tlsConfig.GetConfigForClient = func(*tls.ClientHelloInfo) (*tls.Config, error) { return s.loadTLS() }
	}
	return s, nil
}

func (s *sandboxConfig) loadTLS() (*tls.Config, error) {
	cert, err := tls.LoadX509KeyPair(os.Getenv("TRACKER_SANDBOX_TLS_CERT"), os.Getenv("TRACKER_SANDBOX_TLS_KEY"))
	if err != nil {
		return nil, errors.New("Tracker Sandbox server certificate unavailable")
	}
	ca, err := os.ReadFile(os.Getenv("TRACKER_SANDBOX_CLIENT_CA"))
	pool := x509.NewCertPool()
	if err != nil || !pool.AppendCertsFromPEM(ca) {
		return nil, errors.New("Tracker Sandbox client trust unavailable")
	}
	project := s.project
	if s.gate != nil {
		project = s.gate.policy.ExecutionProjectID
		if sandboxdispatch.SingleDNS(cert.Leaf) != sandboxdispatch.ServerName(project) {
			return nil, errors.New("wrong Tracker Sandbox server identity")
		}
	}
	return &tls.Config{
		MinVersion: tls.VersionTLS13, Certificates: []tls.Certificate{cert}, ClientCAs: pool,
		ClientAuth: tls.RequireAndVerifyClientCert, SessionTicketsDisabled: s.gate != nil,
		VerifyConnection: func(cs tls.ConnectionState) error {
			if s.gate == nil {
				// Existing single-Project certificates may have non-DNS SANs.
				if len(cs.VerifiedChains) > 0 && len(cs.PeerCertificates) > 0 && len(cs.PeerCertificates[0].DNSNames) == 1 &&
					cs.PeerCertificates[0].DNSNames[0] == "tracker-gateway."+project+".internal" {
					return nil
				}
				return errors.New("wrong Tracker gateway identity")
			}
			name := sandboxdispatch.VerifiedDNS(&cs)
			if name == "tracker-gateway."+project+".internal" ||
				name == "tracker-inference."+project+".internal" || name == "tracker-dispatch."+project+".internal" {
				return nil
			}
			return errors.New("wrong Tracker gateway identity")
		},
	}, nil
}

type sandboxRuntime struct {
	server *http.Server
	cancel context.CancelFunc
	done   chan struct{}
	db     *store.Store
}

func (s *sandboxConfig) start(db *store.Store) (*sandboxRuntime, error) {
	listener, err := net.Listen("tcp", s.listen)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(context.Background())
	h := &sandboxHandler{project: s.project, db: db, client: s.client}
	if s.gate != nil {
		h.remote = sandboxdispatch.NewSource(db)
	}
	r := &sandboxRuntime{cancel: cancel, done: make(chan struct{}), db: db, server: &http.Server{
		Handler: h, TLSConfig: s.tlsConfig, ReadTimeout: 10 * time.Second, WriteTimeout: 20 * time.Second,
		IdleTimeout: 30 * time.Second, MaxHeaderBytes: 8192, DisableGeneralOptionsHandler: true,
		BaseContext: func(net.Listener) context.Context { return ctx },
	}}
	if s.gate != nil {
		// One authenticated request per connection. Every verb, including
		// replies to outstanding polls, must use the current projected trust.
		r.server.Protocols = new(http.Protocols)
		r.server.Protocols.SetHTTP1(true)
		r.server.SetKeepAlivesEnabled(false)
	}
	go func() {
		if err := r.server.ServeTLS(listener, "", ""); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Print("Tracker Sandbox listener stopped")
			cancel()
		}
	}()
	go func() {
		defer close(r.done)
		if s.gate != nil {
			s.gate.watch(ctx, db)
		} else {
			s.client.Run(ctx, db)
		}
	}()
	return r, nil
}

func (s *sandboxRuntime) Close() error {
	s.cancel()
	err := s.server.Close()
	<-s.done
	return errors.Join(err, s.db.Close())
}

type sandboxHandler struct {
	project string
	db      *store.Store
	client  *sandboxdispatch.Client
	remote  *sandboxdispatch.Source
}

func (h *sandboxHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// Only the peer project changes. h.project remains the server's workspace.
	project := h.project
	path := r.URL.EscapedPath()
	inference := path == "/v1/admit-inference"
	if h.remote != nil {
		project = h.db.Ergo.ExecutionProjectID
		if !privateRequest(r) {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		name := sandboxdispatch.VerifiedDNS(r.TLS)
		if strings.HasPrefix(path, "/v1/dispatch/") {
			h.remote.ServeHTTP(w, r)
			return
		}
		role := "tracker-gateway."
		if inference {
			role = "tracker-inference."
		}
		if name != role+project+".internal" || h.remote.Draining() {
			w.WriteHeader(http.StatusForbidden)
			return
		}
	} else if inference {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	caller := store.SandboxCaller{
		AssignmentID: r.Header.Get("X-Tracker-Assignment"), PodUID: r.Header.Get("X-Tracker-Pod"), RequestID: r.Header.Get("X-Tracker-Request"),
	}
	for _, key := range []string{"X-Tracker-Assignment", "X-Tracker-Pod", "X-Tracker-Request", "X-Tracker-Project"} {
		if len(r.Header.Values(key)) != 1 {
			w.WriteHeader(http.StatusForbidden)
			return
		}
	}
	if r.Header.Get("X-Tracker-Project") != project || !assignmentID.MatchString(caller.AssignmentID) ||
		!podUID.MatchString(caller.PodUID) || !requestID.MatchString(caller.RequestID) {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	var admission ergorun.Admission
	var op string
	var input store.SandboxInput
	var ok bool
	if h.remote == nil {
		op, input, ok = sandboxRequest(w, r)
	} else {
		op, input, ok = delegatedRequest(w, r, &admission)
	}
	if !ok {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	var target store.SandboxInstance
	err := h.db.InWorkspace(ctx, h.project, false, func(tx *store.Tx) error {
		var err error
		target, err = tx.SandboxTarget(caller.AssignmentID)
		return err
	})
	// Do not block a human reassignment behind a network round trip. Recheck
	// the exact binding under the workspace lock after the live observation.
	if err == nil {
		if h.remote != nil {
			// The proof must still be fresh when we acquire the write lock.
			var stop context.CancelFunc
			ctx, stop = context.WithTimeout(ctx, sandboxdispatch.LiveTimeout)
			defer stop()
			if !h.remote.Live(ctx, target, caller) {
				err = httpx.Forbidden()
			}
		} else if !h.client.Live(ctx, target) {
			err = httpx.Forbidden()
		}
	}
	var result any
	if err == nil {
		err = h.db.InWorkspace(ctx, h.project, true, func(tx *store.Tx) error {
			if h.remote != nil {
				current, err := tx.SandboxTarget(caller.AssignmentID)
				if err != nil {
					return err
				}
				if ctx.Err() != nil || current.ID != target.ID || current.AssignmentID != target.AssignmentID || !current.ExpiresAt.Equal(target.ExpiresAt) {
					return httpx.Forbidden()
				}
				if inference {
					return tx.AdmitInference(caller, admission)
				}
			}
			var err error
			result, err = tx.SandboxOperation(caller, op, input)
			return err
		})
	}
	if err != nil {
		status := http.StatusServiceUnavailable
		var failure *httpx.Error
		if errors.As(err, &failure) && failure.Status >= 400 && failure.Status < 500 {
			status = failure.Status
			if status == http.StatusNotFound {
				status = http.StatusForbidden
			}
		}
		log.Printf("tracker sandbox denied operation=%s assignment=%s request=%s status=%d", op, caller.AssignmentID, caller.RequestID, status)
		w.WriteHeader(status)
		return
	}
	if op == "authorize" || inference {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func sandboxRequest(w http.ResponseWriter, r *http.Request) (string, store.SandboxInput, bool) {
	var input store.SandboxInput
	op, found := strings.CutPrefix(r.URL.EscapedPath(), "/v1/")
	if !found || r.URL.RawQuery != "" || r.URL.ForceQuery {
		return "", input, false
	}
	switch op {
	case "assignment":
		return op, input, r.Method == http.MethodGet && r.ContentLength == 0
	case "authorize":
		return op, input, r.Method == http.MethodPost && r.ContentLength == 0
	case "comments", "heartbeat", "requests", "finish":
		if r.Method != http.MethodPost {
			return "", input, false
		}
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10))
		dec.DisallowUnknownFields()
		if dec.Decode(&input) != nil || dec.Decode(new(any)) != io.EOF {
			return "", input, false
		}
		return op, input, true
	default:
		return "", input, false
	}
}
