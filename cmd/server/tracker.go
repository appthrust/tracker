package main

import (
	"context"
	"errors"
	"io"
	"os"
	"strings"
	"time"

	"github.com/appthrust/appserver-go/appserver/identity"
	"github.com/appthrust/appserver-go/appserver/link"
	"github.com/appthrust/appserver-go/appserver/pending"
	"github.com/appthrust/appserver-go/appserver/platformclient"
	"github.com/appthrust/tracker/cmd/server/internal/api"
	"github.com/appthrust/tracker/cmd/server/internal/directory"
	"github.com/appthrust/tracker/cmd/server/internal/store"
)

const storeOpenTimeout = 30 * time.Second

// storeRetryInitial is the first wait after a failed database connection.
// Tests shorten it.
var storeRetryInitial = time.Second

func trackerHandler(upstreamURL, projectID string) (*pending.Handler, func(), error) {
	auth, err := identity.New(identity.FromEnv("TRACKER"))
	if err != nil {
		return nil, nil, err
	}
	runLease := 10 * time.Minute
	if raw := os.Getenv("TRACKER_RUN_LEASE"); raw != "" {
		runLease, err = time.ParseDuration(raw)
		if err != nil || runLease <= 0 {
			return nil, nil, errors.New("TRACKER_RUN_LEASE must be a positive duration")
		}
	}
	publicURL := os.Getenv("TRACKER_PUBLIC_URL")
	if publicURL != "" {
		origin, err := parseOrigin(publicURL)
		if err != nil || origin.Scheme != "https" || origin.Path != "" || strings.Contains(publicURL, "#") {
			return nil, nil, errors.New("TRACKER_PUBLIC_URL must be an HTTPS origin without a path, query, or fragment")
		}
	}
	if raw := os.Getenv("TRACKER_DIRECTORY_URL"); raw != "" {
		origin, err := parseOrigin(raw)
		if err != nil || (origin.Scheme != "http" && origin.Scheme != "https") {
			return nil, nil, errors.New("TRACKER_DIRECTORY_URL must be an HTTP or HTTPS origin")
		}
	}
	platform := platformclient.New(upstreamURL, projectID, platformclient.WithHTTPClient(auth.HTTPClient()))
	links := link.NewClient(link.NewResolver(platform, "tracker", os.LookupEnv, map[string]link.Required{"directory": {URLEnv: "TRACKER_DIRECTORY_URL", PublicURLEnv: "TRACKER_DIRECTORY_PUBLIC_URL"}}), nil)
	tracker := pending.Serve(api.Unavailable())
	dsn := os.Getenv("TRACKER_DATABASE_URL")
	if dsn == "" {
		dsn = os.Getenv("DATABASE_URL")
	}
	if dsn == "" {
		// Nothing to wait for: the API reports the missing configuration itself.
		tracker.Swap(api.Unavailable())
		return tracker, func() {}, nil
	}
	sandbox, err := sandboxFromEnv(upstreamURL, projectID)
	if err != nil {
		return nil, nil, err
	}
	seed := os.Getenv("TRACKER_DEV_SEED") == "1"
	directoryPublicURL := os.Getenv("TRACKER_DIRECTORY_PUBLIC_URL")
	stop := pending.Connect("tracker database", storeRetryInitial, func(ctx context.Context) (io.Closer, error) {
		ctx, cancel := context.WithTimeout(ctx, storeOpenTimeout)
		defer cancel()
		database, err := store.Open(ctx, dsn)
		if err != nil {
			return nil, err
		}
		if sandbox != nil {
			database.SandboxAgent = sandbox.handle
			if sandbox.gate != nil {
				database.Ergo = sandbox.gate.policy
				database.ErgoDraining = sandbox.gate.draining
			}
		}
		if err := database.ReconcileSandboxPolicy(ctx, projectID); err != nil {
			_ = database.Close()
			return nil, err
		}
		if seed {
			if err := database.SeedDev(ctx, projectID); err != nil {
				_ = database.Close()
				return nil, err
			}
		}
		database.RunLease = runLease
		var closer io.Closer = database
		if sandbox != nil {
			runtime, err := sandbox.start(database)
			if err != nil {
				_ = database.Close()
				return nil, err
			}
			closer = runtime
		}
		tracker.Swap(api.New(database, auth, platform, directory.New(links, directoryPublicURL), projectID))
		return closer, nil
	})
	return tracker, stop, nil
}
