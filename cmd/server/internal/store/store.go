package store

import (
	"context"
	"database/sql"
	"embed"
	"errors"
	"time"

	"github.com/appthrust/appserver-go/appserver/httpx"
	"github.com/appthrust/appserver-go/appserver/pgstore"
	"github.com/appthrust/tracker/cmd/internal/ergorun"
	"github.com/lib/pq"
)

//go:embed migrations/*.sql
var migrations embed.FS

// Store owns the tracker's queries and schema over the shared transaction runner.
type Store struct {
	*pgstore.Store
	// Now may be injected before serving requests for deterministic sprint clocks.
	Now      func() time.Time
	RunLease time.Duration
	// SandboxAgent opts new human assignments to this handle into managed Runs.
	SandboxAgent string
	Ergo         *ergorun.Policy
	// ErgoDraining checks the projected grant again under the workspace lock.
	ErgoDraining func() bool
}
type Tx struct {
	*pgstore.Tx
	WorkspaceID     string
	clock           func() time.Time
	runLease        time.Duration
	sandboxAgent    string
	Ergo            *ergorun.Policy
	ergoDraining    func() bool
	sandboxRun      string
	workspaceLocked bool
}

func Open(ctx context.Context, dsn string) (*Store, error) {
	database, err := pgstore.Open(ctx, dsn, migrations, "tracker_schema_migrations")
	if err != nil {
		return nil, err
	}
	return &Store{Store: database}, nil
}

func (s *Store) Do(ctx context.Context, write bool, fn func(*Tx) error) error {
	return translate(s.Store.Do(ctx, write, func(tx *pgstore.Tx) error {
		return fn(&Tx{Tx: tx, clock: s.Now, runLease: s.RunLease, sandboxAgent: s.SandboxAgent, Ergo: s.Ergo, ergoDraining: s.ErgoDraining})
	}))
}

func (s *Store) InWorkspace(ctx context.Context, workspace string, write bool, fn func(*Tx) error) error {
	return s.Do(ctx, write, func(tx *Tx) error {
		tx.WorkspaceID = workspace
		if write {
			if err := tx.Exec(`SELECT id FROM tracker_workspace WHERE id=$1 FOR UPDATE`, workspace); err != nil {
				return err
			}
			tx.workspaceLocked = true
		}
		return fn(tx)
	})
}

// PostgreSQL timestamps have microsecond precision. Use the same clock
// resolution for SQL predicates and Go-derived lease states.
func (t *Tx) now() time.Time {
	if t.clock != nil {
		return t.clock().UTC().Truncate(time.Microsecond)
	}
	return time.Now().UTC().Truncate(time.Microsecond)
}

func invalid(message string) error { return httpx.Fail(400, "invalid", message) }

func translate(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return httpx.NotFound()
	}
	var pg *pq.Error
	if errors.As(err, &pg) {
		switch pg.Code {
		case "23505":
			return httpx.Conflict("This value is already in use")
		case "23503", "23514":
			return invalid("A referenced resource or value is invalid")
		}
	}
	return err
}
