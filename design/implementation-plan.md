# Bug Tracker: implementation plan

Design: [README.md](./README.md). Repository: `appthrust/tracker` (new,
private until first publication like the other first-party apps). No
`appthrust/platform` change is required.

## Project planning and shared records

[Timeline and project documents](API.md#timeline-and-project-documents)
keeps planning dates and milestone markers separate from actual progress.
The timeline reuses the portfolio filters. A document belongs to exactly
one project, and every change advances a guarded immutable revision.
Archived content stays readable. No new permission layer or external service.

- Timeline backend (deep-worker): migration 022, Project projection,
  dates, deletion checks and one scoped marker query.
- Document backend (deep-worker): migration 023, workspace/project-scoped
  document storage, version history and concurrent edit protection.
- Development adapter (deep-worker): parity in the existing mock and tests.
- Portfolio UI (designer): start and target dates, calendar view, filters,
  undated states, interactive project links.
- Document UI (designer): browse, read, edit, preview, conflict handling,
  archive, revision history and restore.
- Primary: typed contracts, routes, cache behavior, cross-page navigation,
  OpenAPI, integration and release-independent browser acceptance.

## Project coordination

[Project coordination](API.md#project-coordination) extends the Project
aggregate without changing Team membership or personal assignments. A
report is the sole writer of its Health; milestone progress is derived
from the same work statuses as Project progress. The team and lead links
are intentional project choices, never inferred from issue history.

- Ownership and reports (deep-worker): migration 020, Project store and
  endpoints, history and latest snapshot, database and API tests.
- Milestones (deep-worker): migration 021, milestone store and endpoints,
  issue writes, projections, filters and tests.
- Project ownership and health (designer): project properties, overview,
  team participation and portfolio; compose and read reports.
- Milestone surfaces (designer): milestone section, editing, filtering
  and assignment in existing issue workflows.
- Development API (deep-worker): implement matching rules in the existing
  development server and its tests.
- Primary: shared types and routes, API contract and OpenAPI, queries and
  cache behavior, wiring and integrated checks. No live data changes.

## Shared responsibility

[Teams](API.md#teams) adds a single optional ownership dimension to issues.
It does not change the workspace access model. The server owns membership
and issue validation, the Team screens own self-service and shared queues,
and the existing issue forms own assignment. The primary integrates routes,
scope, API client, common queries, OpenAPI, development fixtures and browser
verification. Server, Team screens and issue controls have separate owners.

## Outcome-oriented projects

Reuse the existing project and issue identities; do not split or move any
existing work automatically. The [delivery contract](API.md#outcome-and-delivery)
and `web/src/api/tracker.ts` define the shared read model.

- Store/API (deep-worker): additive migration, validation, scoped progress,
  OpenAPI and database tests, preserving archive and deletion permissions.
- Project surfaces (designer): `/projects` and `/projects/$projectId`,
  create/edit forms and scoped links to themes, stories, work and saved views.
- Integration (primary): routes, navigation, issue authoring and view semantics,
  development server parity, migration and browser verification.

## Focused browsing

The shared read contract is [Scalable issue browsing](API.md#scalable-issue-browsing)
and `web/src/api/issue-groups.ts`. Each projection has one writer:
the server owns scoped rollups and pagination, the mock mirrors them,
and the client owns the selected scope and expansion preferences.

- Store/API (deep-worker): filter-compatible group aggregation and bounded
  list projections with Postgres coverage, including out-of-project parents.
- Query lifecycle (deep-worker): 50-row pages, change-driven refresh and
  cache invalidation without breaking optimistic edits or lease freshness.
- Home and navigation (designer): actionable queues at the bare root,
  retaining explicit list URLs, scope, saved views and keyboard access.
- Epic explorer (designer): initially collapsed hierarchy, remembered
  branches and paged work, including work without a story.
- List state and rendering (deep-worker): paged expansion per group and
  viewport-bounded rendering with keyboard and drag/drop support.
- Integration (primary): shared types, development API parity, integration
  and verification against the database and browser. No deployment or
  issue mutations are part of this change.

## Shared prerequisite (primary, committed first)

1. `gh repo create appthrust/tracker --private`; copy `appthrust/memo`
   skeleton: `go.mod` (module `github.com/appthrust/tracker`, require
   `appserver-go v0.2.0`), `Dockerfile`, `.github/workflows/{ci,publish}.yml`,
   `hack/` publisher renderer and its tests, `web/` tooling
   (`package.json`, `vite.config.ts`, `tsconfig`, Tailwind, i18n wiring).
   Rename every `memo`/`MEMO` occurrence to `tracker`/`TRACKER`.
2. Commit `catalog/entry.yaml` (README §Catalog entry) and
   `cmd/server/internal/api/openapi.json` as the **API contract** both
   workers implement against (paths, schemas, filter JSON, error codes).
3. Commit SQL migrations `001`–`006` (workspace, statuses, labels, issues +
   issue_labels + issue_links, comments + attachments + activity, views) so
   store and mock agree on shapes.

## Slices

| # | Slice | Owner | Files | Acceptance |
| --- | --- | --- | --- | --- |
| A | Domain + store: entities, transitions, identifier sequence, cycle check, `Can()`, filter → SQL, activity emission | `deep-worker` | `cmd/server/internal/{domain,store}` | `go test ./cmd/server/internal/...` green incl. opt-in Postgres tests; `pkg/decidetest`-style purity for `domain` |
| B | HTTP API + server wiring: handlers per `openapi.json`, directory people proxy, attachments streaming, pending/probes/config/releasez, dev seed | `deep-worker` | `cmd/server/{main,server}.go`, `internal/{api,directory}` | `go test ./cmd/server/...`; two-process smoke script in `hack/smoke.sh` passes against local Postgres |
| C | SPA: list/board/detail/report/settings, command palette, keyboard map, saved views, i18n ja/en, mock server covering `openapi.json` | `designer` | `web/src/**` | `bun run typecheck`, `bun test`, mock-driven browser walkthrough: file bug → comment → move on board → saved view |
| D | Publisher + first tag: verify `publish.yml` against Cloud catalog API, `v0.1.0`, Craftsman install and readback | primary | `.github/workflows/publish.yml`, tag | README §Verification readback items observed |

A and B share `internal/domain` types: B imports A's package; A owns it.
C depends only on `openapi.json`. D waits for A–C integrated and smoke green.

## Verification run once after integration (primary)

```sh
go vet ./... && go test ./...
(cd web && bun install --frozen-lockfile && bun run typecheck && bun test && bun run build:image)
bash hack/smoke.sh          # loopback server + local Postgres + curl flow
docker build --platform linux/amd64 --secret id=NODE_AUTH_TOKEN,env=NODE_AUTH_TOKEN -t tracker-local .
```

Then tag `v0.1.0`, confirm `catalog-publish` reports `published`, install on
`pj-a167a047c8d3`, read back `/releasez` and file one real issue.
