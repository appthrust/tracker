package main

import (
	"context"
	"errors"
	"log"
	"os"
	"reflect"
	"sync"
	"time"

	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/appthrust/tracker/cmd/server/internal/store"
)

// The approval and its pins are immutable for this process. A projected
// Secret update may revoke this approval but cannot grant another one.
type policyGate struct {
	policy *ergorun.Policy
	path   string
	mu     sync.Mutex
	file   os.FileInfo
	closed bool
}

func sourcePolicy(project, handle string) (*policyGate, error) {
	path := os.Getenv("TRACKER_ERGO_POLICY_FILE")
	approval := os.Getenv("TRACKER_ERGO_APPROVAL_ID")
	installation := os.Getenv("TRACKER_ERGO_INSTALLATION_UID")
	sourceUID := os.Getenv("TRACKER_ERGO_SOURCE_UID")
	if path == "" && approval == "" && installation == "" && sourceUID == "" {
		return nil, nil
	}
	file, err := os.Stat(path)
	if err != nil {
		return nil, errors.New("Tracker Ergo disclosure policy unavailable")
	}
	p, err := ergorun.LoadPolicy(path)
	if err != nil || project != p.SourceProjectID || sourceUID != p.SourceProjectUID || handle != p.AgentHandle ||
		approval != p.ApprovalID || installation != p.InstallationUID || os.Getenv("TRACKER_SANDBOX_TOKEN_FILE") != "" {
		return nil, errors.New("invalid Tracker Ergo source configuration")
	}
	return &policyGate{policy: p, path: path, file: file, closed: p.Drain}, nil
}

// Called at the point of use, including under the workspace lock. Never
// perform another transaction or wait on the background reconciler here.
func (g *policyGate) draining() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !g.closed {
		file, err := os.Stat(g.path)
		if err != nil || !time.Now().Before(g.policy.ExpiresAt) {
			g.closed = true
		} else if !os.SameFile(g.file, file) || !g.file.ModTime().Equal(file.ModTime()) || g.file.Size() != file.Size() {
			// Root/key rotation can reproject an unchanged policy too.
			p, err := ergorun.LoadPolicy(g.path)
			g.closed = err != nil || !reflect.DeepEqual(p, g.policy)
			g.file = file
		}
	}
	return g.closed
}

// Revoke outstanding work even if the remote worker is offline. Startup
// reconciliation handles an already drained policy, including after restart.
func (g *policyGate) watch(ctx context.Context, db *store.Store) {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if !g.draining() {
				continue
			}
			attempt, cancel := context.WithTimeout(ctx, 5*time.Second)
			err := db.ReconcileSandboxPolicy(attempt, g.policy.SourceProjectID)
			cancel()
			if err == nil {
				return
			}
			log.Print("Tracker Ergo drain reconciliation unavailable")
			ticker.Reset(10 * time.Second)
		}
	}
}
