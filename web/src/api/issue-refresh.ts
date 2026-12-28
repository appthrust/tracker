import { queryOptions, type InfiniteData, type Query, type QueryClient } from '@tanstack/react-query'
import { matchesFilter } from '../model/issues'
import type { IssueGroupSummary } from './issue-groups'
import { isTrackerError, trackerApi, type Filter, type Issue, type IssuePage, type IssueSummary, type Me, type TrackerEvent, type Workspace } from './tracker'

// Heartbeats, lease expiry, attachments, comment edits/deletes and changes to
// referenced resources need not emit events. Reconcile even on a quiet feed.
const RECONCILE_MS = 120_000
export const collectionRefresh = { refetchInterval: RECONCILE_MS, staleTime: RECONCILE_MS }
export type IssueLists = InfiniteData<IssuePage, string | null> | IssuePage

export function isIssueCollection({ queryKey: [root, kind] }: Query) {
  return root === 'tracker' && (kind === 'issues' || kind === 'issue-groups')
}

/** Only issue pages belong to the optimistic write path. Group arrays are a separate projection. */
export function findRow(data: IssueLists | undefined, matches: (issue: IssueSummary) => boolean) {
  if (!data) return
  if ('items' in data) return data.items.find(matches)
  for (const page of data.pages) {
    const row = page.items.find(matches)
    if (row) return row
  }
}

function findSummary(query: Query, matches: (issue: IssueSummary) => boolean) {
  if (query.queryKey[1] === 'issue-groups') {
    const groups = query.state.data as IssueGroupSummary[] | undefined
    return groups?.find(({ header }) => header && matches(header))?.header
  }
  return findRow(query.state.data as IssueLists | undefined, matches)
}

export function cachedIssue(client: QueryClient, id: string) {
  let latest: IssueSummary | undefined
  let updatedAt = -1
  const matches = (issue: IssueSummary) => issue.id === id
  for (const query of client.getQueryCache().getAll()) {
    if (query.state.isInvalidated || query.state.dataUpdatedAt <= updatedAt || query.queryKey[0] !== 'tracker') continue
    const issue = query.queryKey[1] === 'issue' ? (query.state.data as IssueSummary | undefined) : isIssueCollection(query) && findSummary(query, matches)
    if (issue && matches(issue)) {
      latest = issue
      updatedAt = query.state.dataUpdatedAt
    }
  }
  return latest
}

// null = known absent (create/delete); undefined = previous scope unknown.
export type IssueChange = {
  id: string
  before: IssueSummary | null | undefined
  after: (IssueSummary & Partial<Pick<Issue, 'children'>>) | null
  unknownStatus?: boolean
}

function member(filter: Filter, issue: IssueSummary, me: string | undefined, unknownStatus?: boolean) {
  // Prune by the scopes known from a summary and the event's IssueRef.
  // Assignment, search and other mutable facets may admit unseen rows.
  const { project, team, milestone, epic, story, sprint, type, parent, reporter, status } = filter
  return matchesFilter(issue, { project, team, milestone, epic, story, sprint, type, parent, reporter: me ? reporter : undefined, status: unknownStatus ? undefined : status }, {
    me: me ?? '', statuses: [], activeSprintId: issue.sprint?.state === 'active' ? issue.sprint.id : null,
  })
}

function subtree(filter: Filter, issue: IssueSummary | null, removedEpic = false) {
  const epic = issue?.type === 'epic' ? issue.id : issue?.epic?.id ?? 'none'
  const story = issue?.type === 'story' ? issue.id : issue?.story?.id ?? 'none'
  // Removing an epic leaves its stories intact in the "no epic" branch.
  return (!filter.epic || filter.epic.includes(epic)) && (!filter.story || filter.story.includes(story) || issue?.type === 'epic' || removedEpic)
}

function affected(query: Query, changes: IssueChange[], me: string | undefined) {
  // An in-flight first snapshot has no rows yet to establish its previous
  // membership or discover cross-project headers.
  if (query.state.data === undefined && query.state.fetchStatus === 'fetching') return true
  const [, kind, key, scope] = query.queryKey
  const groups = kind === 'issue-groups'
  // Previews use the same scoped filters as the lists they link to.
  if (!groups && typeof key === 'string' && key !== 'all' && key !== 'preview') return true
  const filter = (groups || key === 'all' || key === 'preview' ? scope : key) as Filter
  return changes.some(({ id, before, after, unknownStatus }) => {
    if ((after && member(filter, after, me, unknownStatus)) || (before && before !== after && member(filter, before, me))) return true
    // Header progress is global, and a header outside the project can be
    // present solely because of a matching descendant.
    if (findSummary(query, (row) => row.id === id || row.parent?.id === id || row.story?.id === id || row.epic?.id === id ||
      row.id === before?.story?.id || row.id === before?.epic?.id || row.id === after?.story?.id || row.id === after?.epic?.id)) return true
    if (before === null) return false
    // A move or deletion also changes descendants, even across projects. For
    // an unseen source we cannot exclude a previous membership from rollups.
    if (!before && groups) return true
    if (after && before && after.type === before.type && after.parent?.id === before.parent?.id) return false
    if (after?.children?.length === 0) return false
    if (!after && filter.parent === 'none') return true
    if (filter.epic || filter.story) return !before || subtree(filter, before) || subtree(filter, after, !after && before.type === 'epic')
    return groups || Boolean(findSummary(query, (row) => row.parent !== null))
  })
}

export async function invalidateIssueCollections(client: QueryClient, changes?: IssueChange[]) {
  const me = client.getQueryData<Me>(['tracker', 'me'])?.sub
  const targets = client.getQueryCache().findAll({ predicate: (query) => isIssueCollection(query) && (!changes || affected(query, changes, me)) })
  if (!targets.length) return
  const selected = new Set(targets)
  const predicate = (query: Query) => selected.has(query)
  // invalidateQueries alone reuses an in-flight *first* load. Its old snapshot
  // could then commit after the event and clear the invalidation.
  if (targets.some((query) => query.state.fetchStatus === 'fetching')) await client.cancelQueries({ fetchStatus: 'fetching', predicate })
  await client.invalidateQueries({ predicate })
}

/** Comment, attachment, run and request writes don't move the issue between groups. */
export function invalidateIssueActivity(client: QueryClient, id: string, statusId?: string) {
  const before = cachedIssue(client, id)
  const after = before && statusId && statusId !== before.statusId ? { ...before, statusId } : before
  return invalidateIssueCollections(client, after ? [{ id, before, after }] : undefined)
}

// Bound both event traffic and follow-up reads. A backlog costs one head
// lookup and one reconciliation, never a loop through workspace history.
const EVENT_LIMIT = 32
const CHANGE_LIMIT = 8

function changesScope(event: TrackerEvent) {
  if (event.type !== 'issue.updated') return false
  const fields = (event.data as { fields?: unknown } | null)?.fields
  return !Array.isArray(fields) || fields.some((field) => ['type', 'parent', 'project', 'team', 'milestone', 'sprint'].includes(field))
}

async function readChange(client: QueryClient, id: string, events: TrackerEvent[]): Promise<IssueChange> {
  const before = events.some((event) => event.type === 'issue.created') ? null : cachedIssue(client, id)
  if (events.some((event) => event.type === 'issue.deleted')) return { id, before, after: null }
  const moved = events.some(changesScope)
  if (before && !moved) {
    const statusId = events.at(-1)?.issue?.statusId
    return { id, before, after: statusId && statusId !== before.statusId ? { ...before, statusId } : before }
  }
  try {
    const after = await trackerApi.issues.get(id)
    if (before === undefined && !moved) return { id, before: after, after, unknownStatus: events.some((event) => event.type === 'issue.updated') }
    return { id, before, after }
  } catch (error) {
    // It may have disappeared since the event read; never keep a deleted row.
    if (isTrackerError(error, 'not_found')) return { id, before, after: null }
    throw error
  }
}

export function issueEventsQuery(workspace: string, viewer: string) {
  const queryKey = ['tracker', 'issue-events', workspace, viewer] as const
  return queryOptions({
    queryKey,
    retry: false,
    queryFn: async ({ client, signal }): Promise<number> => {
      const previous = client.getQueryState<number>(queryKey)
      const after = previous?.data
      const page = await trackerApi.events({ after, limit: EVENT_LIMIT })
      if (signal.aborted) return page.next
      if (after === undefined) {
        // Reads remain usable if the initial head lookup failed. Cover that gap
        // when the feed becomes available again.
        if (previous?.errorUpdatedAt) void invalidateIssueCollections(client)
        return page.next
      }
      if (page.items.length === EVENT_LIMIT || page.next !== after + page.items.length || page.items.some((event, i) => event.seq !== after + i + 1)) {
        const head = await trackerApi.events()
        if (!signal.aborted) void invalidateIssueCollections(client)
        return head.next
      }
      if (!page.items.length) return page.next
      const byId = new Map<string, TrackerEvent[]>()
      for (const event of page.items) {
        const id = event.issue?.id ?? (event.type === 'issue.deleted' && typeof event.data === 'string' ? event.data : null)
        if (!id) {
          void invalidateIssueCollections(client)
          return page.next
        }
        const events = byId.get(id)
        if (events) events.push(event)
        else byId.set(id, [event])
      }
      const changes = byId.size <= CHANGE_LIMIT ? await Promise.all(Array.from(byId, ([id, events]) => readChange(client, id, events))) : undefined
      if (!signal.aborted) void invalidateIssueCollections(client, changes)
      return page.next
    },
  })
}

/** Establish the shared high-water mark *before* the first list snapshot.
 * Concurrent first reads and the shell observer share React Query's promise. */
export async function primeIssueCursor(client: QueryClient) {
  const workspace = client.getQueryData<Workspace>(['tracker', 'workspace'])
  const me = client.getQueryData<Me>(['tracker', 'me'])
  if (!workspace || !me) return
  const events = issueEventsQuery(workspace.id, me.sub)
  if (client.getQueryData(events.queryKey) === undefined) await client.prefetchQuery(events)
}
