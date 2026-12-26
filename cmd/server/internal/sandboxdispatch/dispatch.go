package sandboxdispatch

import (
	"context"
	"time"

	"github.com/appthrust/tracker/cmd/server/internal/store"
)

const (
	success  = "ok"
	retry    = "retry"
	failed   = "failed"
	missing  = "missing"
	deferred = "deferred"
)

// Run drains available jobs until cancellation. The store owns per-Run retry
// timing and stale-claim recovery; only an idle or unavailable queue needs a wait.
func (c *Client) Run(ctx context.Context, db *store.Store) {
	drain(ctx, func(ctx context.Context) bool { return c.processOne(ctx, db) })
}

func drain(ctx context.Context, next func(context.Context) bool) {
	for ctx.Err() == nil {
		if next(ctx) {
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Second):
		}
	}
}

func (c *Client) processOne(ctx context.Context, db *store.Store) bool {
	var job store.SandboxJob
	claimCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	err := db.InWorkspace(claimCtx, c.project, true, func(tx *store.Tx) error {
		var err error
		job, err = tx.ClaimSandboxJob()
		return err
	})
	cancel()
	if err != nil || job.RunID == "" {
		return false
	}

	// Release the workspace lock before any HTTP I/O. The running agent itself
	// needs that lock to comment and finish before console execution returns.
	instance, result := c.perform(ctx, job)

	// Persist an observed creation or ambiguous execution even during shutdown.
	completeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	return db.InWorkspace(completeCtx, c.project, true, func(tx *store.Tx) error {
		return tx.CompleteSandboxJob(job, instance, result)
	}) == nil
}

func (c *Client) perform(ctx context.Context, job store.SandboxJob) (store.SandboxInstance, string) {
	switch job.Action {
	case store.SandboxCreate:
		return c.create(ctx, job)
	case store.SandboxExec:
		return job.Sandbox, c.exec(ctx, job.Sandbox)
	case store.SandboxDelete:
		return job.Sandbox, c.remove(ctx, job)
	default:
		return store.SandboxInstance{}, failed
	}
}
