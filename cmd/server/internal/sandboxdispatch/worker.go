package sandboxdispatch

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"os"
	"time"
)

const dispatchDir = "/var/run/secrets/appthrust/tracker-dispatch"

var errDispatchTLS = errors.New("Tracker dispatcher trust unavailable")

type worker struct {
	platform *Client
	pins     pins
	origin   string
	rpc      *http.Transport
}

// RunWorker is the execution-only entry point. The worker opens no listener
// and has no Tracker database or user credentials. The live loop must keep
// serving while the job loop waits for /tracker-agent to exit.
func RunWorker(ctx context.Context) error {
	p := pins{
		Project: os.Getenv("TRACKER_DISPATCH_PROJECT"), Source: os.Getenv("TRACKER_DISPATCH_SOURCE"),
		Approval: os.Getenv("TRACKER_DISPATCH_APPROVAL"), Installation: os.Getenv("TRACKER_DISPATCH_INSTALLATION"),
		ProjectUID: os.Getenv("TRACKER_DISPATCH_PROJECT_UID"), SourceUID: os.Getenv("TRACKER_DISPATCH_SOURCE_UID"),
		MemberUID: os.Getenv("TRACKER_DISPATCH_MEMBER_UID"), BindingUID: os.Getenv("TRACKER_DISPATCH_BINDING_UID"),
		TemplateUID: os.Getenv("TRACKER_DISPATCH_TEMPLATE_UID"),
	}
	if !p.valid() || os.Getenv("TRACKER_SANDBOX_TOKEN_FILE") != dispatchDir+"/token" ||
		os.Getenv("TRACKER_DATABASE_URL") != "" || os.Getenv("DATABASE_URL") != "" || os.Getenv("TRACKER_ERGO_POLICY_FILE") != "" {
		return errors.New("invalid Tracker dispatcher configuration")
	}
	client, err := New(os.Getenv("TRACKER_DISPATCH_ORIGIN"), p.Project, os.Getenv("TRACKER_SANDBOX_TEMPLATE"), dispatchDir+"/token")
	if err != nil {
		return err
	}
	w, err := newWorker(client, p, dispatchDir)
	if err != nil {
		return err
	}
	done := make(chan struct{})
	go func() {
		defer close(done)
		drain(ctx, w.checkOne)
	}()
	drain(ctx, w.runOne)
	<-done
	return nil
}

func newWorker(platform *Client, p pins, dir string) (*worker, error) {
	server := ServerName(p.Project)
	load := func() (*tls.Config, error) {
		cert, err := tls.LoadX509KeyPair(dir+"/client.crt", dir+"/client.key")
		if err != nil || SingleDNS(cert.Leaf) != "tracker-dispatch."+p.Project+".internal" {
			return nil, errDispatchTLS
		}
		ca, err := os.ReadFile(dir + "/ca.crt")
		roots := x509.NewCertPool()
		if err != nil || !roots.AppendCertsFromPEM(ca) {
			return nil, errDispatchTLS
		}
		return &tls.Config{
			Certificates: []tls.Certificate{cert}, RootCAs: roots, MinVersion: tls.VersionTLS13, ServerName: server,
			VerifyConnection: func(cs tls.ConnectionState) error {
				if VerifiedDNS(&cs) != server {
					return errDispatchTLS
				}
				return nil
			},
		}, nil
	}
	if _, err := load(); err != nil {
		return nil, err
	}
	return &worker{platform: platform, pins: p, origin: "https://" + server + ":9443", rpc: &http.Transport{
		DisableKeepAlives: true, DisableCompression: true, MaxResponseHeaderBytes: 8192,
		DialTLSContext: func(ctx context.Context, network, address string) (net.Conn, error) {
			config, err := load()
			if err != nil {
				return nil, err
			}
			// Do not send even a poll to a server that only does one-way TLS.
			presented := false
			config.GetClientCertificate = func(info *tls.CertificateRequestInfo) (*tls.Certificate, error) {
				cert := &config.Certificates[0]
				if err := info.SupportsCertificate(cert); err != nil {
					return nil, err
				}
				presented = true
				return cert, nil
			}
			d := tls.Dialer{Config: config, NetDialer: &net.Dialer{Timeout: LiveTimeout}}
			conn, err := d.DialContext(ctx, network, address)
			if err == nil && !presented {
				conn.Close()
				return nil, errDispatchTLS
			}
			return conn, err
		},
	}}, nil
}

// RoundTrip never follows a redirect. The machine token is used solely by
// Client for the pinned Platform origin; never attach it to these requests.
func (w *worker) call(ctx context.Context, path string, in, out any) int {
	timeout := 7 * time.Second
	if path == pollPath {
		timeout = pollWait + 3*time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	body, err := json.Marshal(in)
	if err != nil || len(body) > messageLimit {
		return 0
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.origin+path, bytes.NewReader(body))
	if err != nil {
		return 0
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Tracker-Project", w.pins.Project)
	resp, err := w.rpc.RoundTrip(req)
	if err != nil {
		return 0
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusOK && (out == nil || resp.Header.Get("Content-Type") != "application/json" ||
		resp.ContentLength > messageLimit || !readMessage(resp.Body, out) || len(resp.Trailer) != 0) {
		return 0
	}
	return resp.StatusCode
}

func (w *worker) runOne(ctx context.Context) bool {
	var next lease
	if w.call(ctx, claimPath, w.pins, &next) != http.StatusOK || !next.valid(w.pins, time.Now()) {
		return false
	}
	jobCtx, cancel := context.WithDeadline(ctx, next.Job.ClaimUntil.Add(-5*time.Second))
	if jobCtx.Err() != nil {
		cancel()
		return false
	}
	instance, result := w.platform.perform(jobCtx, next.Job)
	cancel()
	// Report ambiguous submissions even during shutdown. As in local mode,
	// only the store can authorize recovery; never resubmit a lost exec.
	report, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	return w.call(report, completePath, completion{Lease: next, Instance: instance, Result: result}, nil) == http.StatusNoContent
}

func (w *worker) checkOne(ctx context.Context) bool {
	var check challenge
	switch w.call(ctx, pollPath, w.pins, &check) {
	case http.StatusNoContent:
		return true
	case http.StatusOK:
		if check.Pins != w.pins || check.Nonce == "" || check.Caller.AssignmentID != check.Target.AssignmentID ||
			check.Caller.PodUID == "" || check.Caller.RequestID == "" || !time.Now().Before(check.Until) {
			return false
		}
	default:
		return false
	}
	ctx, cancel := context.WithDeadline(ctx, check.Until)
	defer cancel()
	live := w.platform.Live(ctx, check.Target)
	return w.call(ctx, replyPath, proof{Challenge: check, Live: live}, nil) == http.StatusNoContent
}
