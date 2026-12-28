// Read-model loading and writes (React Query). Every query is a
// `queryOptions()` / `infiniteQueryOptions()` factory so route loaders
// (`ensureQueryData`) and components share one key and fetcher. Freshness:
// the authenticated shell polls one event cursor for all issue collections.
// Reference data, the inbox and issue details retain the 15 s interval.
// Issue edits (status, priority, assignee, labels,
// project, parent, …) are optimistic: lists and the open issue change at once
// and roll back on failure. Sprints, burndown and velocity share one key
// prefix, refreshed by every issue write (estimates, statuses and membership
// move the ledger). Agent work (answers, canceled runs) refreshes issues,
// timelines, the inbox and the agents list together.
import { infiniteQueryOptions, QueryClient, queryOptions, useMutation, useQuery, useQueryClient, type Query } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { compactFilter, levelOf } from '../model/issues'
import { sprintRef } from '../model/sprints'
import { teamsQuery } from './teams'
import {
  cachedIssue,
  collectionRefresh,
  findRow,
  invalidateIssueActivity,
  invalidateIssueCollections,
  isIssueCollection,
  issueEventsQuery,
  primeIssueCursor,
  type IssueChange,
  type IssueLists,
} from './issue-refresh'
import {
  trackerApi,
  TrackerApiError,
  type Actor,
  type AnswerInput,
  type CreateAgentInput,
  type CreateIssueInput,
  type CreateProjectInput,
  type CreateSprintInput,
  type CreateViewInput,
  type Filter,
  type InboxAck,
  type Issue,
  type IssuePage,
  type IssueRef,
  type IssueSummary,
  type Label,
  type LabelColor,
  type Person,
  type Project,
  type RequestListParams,
  type Sort,
  type Sprint,
  type SprintRef,
  type StatusCategory,
  type Unit,
  type UpdateAgentInput,
  type UpdateIssueInput,
  type UpdateProjectInput,
  type UpdateSprintInput,
  type UpdateViewInput,
  type UpdateWorkspaceInput,
} from './tracker'

/** Retries for a call nothing answered (rollout gap, network blip). */
const TRANSIENT_RETRIES = 3
export const REFETCH_INTERVAL_MS = 15_000

/** Any answer with a status (4xx, coded 5xx) is final; unanswered calls are retried with backoff. */
export const retryQuery = (failureCount: number, error: unknown) =>
  error instanceof TrackerApiError && !error.transient ? false : failureCount < TRANSIENT_RETRIES

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: retryQuery,
      retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 8000),
      staleTime: 5_000,
      refetchInterval: REFETCH_INTERVAL_MS,
      refetchOnWindowFocus: true,
    },
  },
})

/** Every tracker key starts with this. */
export const TRACKER_KEY = ['tracker'] as const
const ISSUES_KEY = [...TRACKER_KEY, 'issues'] as const
const ISSUE_KEY = [...TRACKER_KEY, 'issue'] as const
const SPRINTS_KEY = [...TRACKER_KEY, 'sprints'] as const
const INBOX_KEY = [...TRACKER_KEY, 'inbox'] as const
const AGENTS_KEY = [...TRACKER_KEY, 'agents'] as const
const REQUESTS_KEY = [...TRACKER_KEY, 'requests'] as const

export const meQuery = queryOptions({ queryKey: [...TRACKER_KEY, 'me'], queryFn: () => trackerApi.me(), staleTime: 60_000 })
export const workspaceQuery = queryOptions({ queryKey: [...TRACKER_KEY, 'workspace'], queryFn: () => trackerApi.workspace.get() })
export const statusesQuery = queryOptions({ queryKey: [...TRACKER_KEY, 'statuses'], queryFn: () => trackerApi.statuses.list() })
export const labelsQuery = queryOptions({ queryKey: [...TRACKER_KEY, 'labels'], queryFn: () => trackerApi.labels.list() })
export const viewsQuery = queryOptions({ queryKey: [...TRACKER_KEY, 'views'], queryFn: () => trackerApi.views.list() })
/** Every project, archived included: issues keep showing an archived project's name; pickers offer active ones only. */
export const projectsQuery = queryOptions({ queryKey: [...TRACKER_KEY, 'projects'], queryFn: () => trackerApi.projects.list({ includeArchived: true }) })
/** Every sprint in API order (active, planned by start, closed newest first). */
export const sprintsQuery = queryOptions({ queryKey: [...SPRINTS_KEY, 'list'], queryFn: () => trackerApi.sprints.list() })
export const sprintQuery = (id: string) => queryOptions({ queryKey: [...SPRINTS_KEY, 'one', id], queryFn: () => trackerApi.sprints.get(id) })
export const burndownQuery = (id: string, unit: Unit, project?: string | null) =>
  queryOptions({ queryKey: [...SPRINTS_KEY, 'burndown', id, unit, project ?? null], queryFn: () => trackerApi.sprints.burndown(id, { unit, project }) })
export const velocityQuery = (unit: Unit, project?: string | null) => queryOptions({ queryKey: [...SPRINTS_KEY, 'velocity', unit, project ?? null], queryFn: () => trackerApi.velocity({ unit, project }) })

/** One observer in the authenticated shell. Route/filter changes keep the
 * workspace cursor; a different workspace or caller must not reuse old rows. */
export function useIssueRefresh() {
  const client = useQueryClient()
  const { data: workspace } = useQuery({ ...workspaceQuery, enabled: false, select: (value) => value.id })
  const { data: viewer } = useQuery({ ...meQuery, enabled: false, select: (value) => value.sub })
  const previous = useRef({ workspace, viewer })
  useEffect(() => {
    if (!workspace || !viewer) return
    if (previous.current.workspace !== workspace || previous.current.viewer !== viewer) {
      previous.current = { workspace, viewer }
      void client.resetQueries({ predicate: (query) => isIssueCollection(query) || (query.queryKey[0] === 'tracker' && query.queryKey[1] === 'issue') })
    }
  }, [client, viewer, workspace])
  useQuery({
    ...issueEventsQuery(workspace ?? '', viewer ?? ''),
    enabled: Boolean(workspace && viewer),
    refetchInterval: REFETCH_INTERVAL_MS,
    notifyOnChangeProps: [],
  })
}

/** Ordinary lists page through the matching rows; exhaustive pickers use the server maximum. */
export const ISSUE_PAGE_SIZE = 50
const EXHAUSTIVE_PAGE_SIZE = 200

export const issuesQuery = (filter: Filter, sort: Sort) => {
  const compact = compactFilter(filter)
  return infiniteQueryOptions({
    ...collectionRefresh,
    queryKey: [...ISSUES_KEY, compact, sort],
    queryFn: async ({ client, pageParam }) => {
      await primeIssueCursor(client)
      return trackerApi.issues.list({ filter: compact, sort, cursor: pageParam, limit: ISSUE_PAGE_SIZE })
    },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  })
}

/** First page only, e.g. the home queues. */
export const issuePreviewQuery = (filter: Filter, sort: Sort, limit: number) => {
  const compact = compactFilter(filter)
  return queryOptions({
    ...collectionRefresh,
    queryKey: [...ISSUES_KEY, 'preview', compact, sort, limit],
    queryFn: async ({ client }) => {
      await primeIssueCursor(client)
      return trackerApi.issues.list({ filter: compact, sort, limit })
    },
  })
}

/** Explicitly exhaustive reads, e.g. hierarchy pickers and sprint dialogs. */
export const allIssuesQuery = (filter: Filter, sort: Sort) => {
  const compact = compactFilter(filter)
  return queryOptions({
    ...collectionRefresh,
    queryKey: [...ISSUES_KEY, 'all', compact, sort],
    queryFn: async ({ client }): Promise<IssuePage> => {
      await primeIssueCursor(client)
      const items: IssueSummary[] = []
      let cursor: string | null = null
      do {
        const page: IssuePage = await trackerApi.issues.list({ filter: compact, sort, cursor, limit: EXHAUSTIVE_PAGE_SIZE })
        items.push(...page.items)
        cursor = page.nextCursor
      } while (cursor)
      return { items, nextCursor: null }
    },
  })
}

/** Every epic (resp. story), by number: group headers, pickers and the overview. */
export const epicsQuery = allIssuesQuery({ type: ['epic'] }, 'number')
export const storiesQuery = allIssuesQuery({ type: ['story'] }, 'number')
/** An issue's direct children with their types (hierarchy checks, the epic/story child list). */
export const childrenQuery = (issueId: string) => allIssuesQuery({ parent: issueId }, 'number')

/** Issue search for the palette and relation pickers (title/identifier words). */
export const issueSearchQuery = (q: string) =>
  queryOptions({
    ...collectionRefresh,
    queryKey: [...ISSUES_KEY, 'search', q.trim()],
    queryFn: async ({ client }) => {
      await primeIssueCursor(client)
      return trackerApi.issues.list({ filter: q.trim() ? { q: q.trim() } : {}, sort: 'updated', limit: 20 })
    },
    staleTime: 10_000,
  })

/** `APT-12` (normalized to upper case) or ULID. */
export const issueQuery = (key: string) =>
  queryOptions({ queryKey: [...ISSUE_KEY, key.toUpperCase()], queryFn: () => trackerApi.issues.get(key) })

export const timelineQuery = (issueId: string) => queryOptions({ queryKey: [...TRACKER_KEY, 'timeline', issueId], queryFn: () => trackerApi.issues.timeline(issueId) })

export const peopleQuery = (q: string) =>
  queryOptions({ queryKey: [...TRACKER_KEY, 'people', q.trim()], queryFn: () => trackerApi.people(q.trim() || undefined), staleTime: 60_000, refetchInterval: false })

/** Every agent, disabled ones included: history keeps showing their names; pickers offer active ones only. */
export const agentsQuery = queryOptions({ queryKey: [...AGENTS_KEY, 'list'], queryFn: () => trackerApi.agents.list({ includeDisabled: true }) })
/** The caller's queue (open requests first); the sidebar count reads the same query. */
export const inboxQuery = queryOptions({ queryKey: INBOX_KEY, queryFn: () => trackerApi.inbox.list() })
export const requestsQuery = (params: RequestListParams) => queryOptions({ queryKey: [...REQUESTS_KEY, params], queryFn: () => trackerApi.requests.list(params) })
/** One run (a review shows its summary and links). */
export const runQuery = (id: string) => queryOptions({ queryKey: [...TRACKER_KEY, 'run', id], queryFn: () => trackerApi.runs.get(id) })

// --- optimistic issue edits --------------------------------------------------

/**
 * The summary/issue as it will look after `input`; `assignee` is the picked
 * person for display, `parent` the picked parent's summary, from which the
 * derived `epic`/`story` follow at once (the server recomputes them), and
 * `sprint` the ref of the sprint `sprintId` names.
 */
export function applyIssuePatch<T extends IssueSummary>(issue: T, input: UpdateIssueInput, assignee?: Actor | null, parent?: IssueSummary | null, sprint?: SprintRef | null, delegator?: Person | null): T {
  const next: T = { ...issue }
  if (input.title !== undefined) next.title = input.title
  if (input.type !== undefined) next.type = input.type
  if (input.priority !== undefined) next.priority = input.priority
  if (input.statusId !== undefined) next.statusId = input.statusId
  if (input.labelIds !== undefined) next.labelIds = input.labelIds
  if (input.dueOn !== undefined) next.dueOn = input.dueOn
  if (input.report !== undefined) next.report = input.report
  if (input.projectId !== undefined && input.projectId !== issue.projectId) {
    next.projectId = input.projectId
    next.milestoneId = null
  }
  if (input.milestoneId !== undefined) next.milestoneId = input.milestoneId
  if (input.teamId !== undefined) next.teamId = input.teamId
  if (input.estimate !== undefined) next.estimate = input.estimate
  if (input.sprintId !== undefined) next.sprint = input.sprintId === null ? null : (sprint ?? issue.sprint)
  if (input.assigneeSub !== undefined && input.assigneeSub !== (issue.assignee?.sub ?? null)) {
    next.assignee = input.assigneeSub === null ? null : (assignee ?? issue.assignee)
    // A new assignee ends the agent's run (the server cancels it as `reassigned`); an agent assignee gets its delegator.
    next.activeRun = null
    next.delegator = next.assignee?.kind === 'agent' ? (delegator ?? issue.delegator) : null
  }
  if (input.parentId === null) Object.assign(next, { parent: null, epic: null, story: null })
  else if (input.parentId !== undefined && parent?.id === input.parentId) {
    const ref = { id: parent.id, identifier: parent.identifier, title: parent.title, statusId: parent.statusId }
    // Nearest strict ancestors: the parent itself when it is an epic/story, else the parent's own.
    next.parent = ref
    next.epic = parent.type === 'epic' ? ref : parent.epic
    next.story = parent.type === 'story' ? ref : levelOf(parent.type) === 0 ? parent.story : null
  }
  if ('description' in next && input.description !== undefined) (next as unknown as Issue).description = input.description
  return next
}

const listsContaining = (id: string) => ({
  queryKey: ISSUES_KEY,
  predicate: (query: Query) => Boolean(findRow(query.state.data as IssueLists | undefined, (row) => row.id === id)),
})
const detailsContaining = (id: string) => ({ queryKey: ISSUE_KEY, predicate: (query: Query) => (query.state.data as Issue | undefined)?.id === id })

/** Writes `update` into every cached list (paged or loaded whole) and the cached issue detail with this id. */
function patchCaches(client: QueryClient, id: string, update: <T extends IssueSummary>(issue: T) => T) {
  const patchPage = (page: IssuePage) => {
    const index = page.items.findIndex((item) => item.id === id)
    if (index === -1) return page
    const items = page.items.slice()
    items[index] = update(items[index])
    return { ...page, items }
  }
  client.setQueriesData<IssueLists>(listsContaining(id), (data) => (!data ? data : 'pages' in data ? { ...data, pages: data.pages.map(patchPage) } : patchPage(data)))
  client.setQueriesData<Issue>(detailsContaining(id), (data) => (data ? update(data) : data))
}

/** `assignee`: the picked actor for display; `delegator`: who the agent will answer to (the signed-in person) when the pick is an agent. */
export type IssueEdit = { id: string; input: UpdateIssueInput; assignee?: Actor | null; parent?: IssueSummary | null; delegator?: Person | null }

export function useUpdateIssue() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, input }: IssueEdit) => trackerApi.issues.update(id, input),
    onMutate: async ({ id, input, assignee, parent, delegator }) => {
      await Promise.all([client.cancelQueries(listsContaining(id)), client.cancelQueries(detailsContaining(id))])
      const lists = client.getQueriesData<IssueLists>(listsContaining(id))
      const details = client.getQueriesData<Issue>(detailsContaining(id))
      const before = cachedIssue(client, id)
      const picked = input.sprintId ? client.getQueryData<Sprint[]>(sprintsQuery.queryKey)?.find((sprint) => sprint.id === input.sprintId) : undefined
      patchCaches(client, id, (issue) => applyIssuePatch(issue, input, assignee, parent, picked ? sprintRef(picked) : undefined, delegator))
      return { lists, details, before }
    },
    onError: (_error, _edit, snapshot) => {
      for (const [key, data] of [...(snapshot?.lists ?? []), ...(snapshot?.details ?? [])]) client.setQueryData(key, data)
    },
    onSuccess: (issue) => {
      const { description: _description, children: _children, blocks: _blocks, blockedBy: _blockedBy, ...summary } = issue
      patchCaches(client, issue.id, (cached) => ('description' in cached ? ({ ...cached, ...issue } as typeof cached) : ({ ...cached, ...summary } as typeof cached)))
    },
    onSettled: (issue, _error, { id, input }, snapshot) => {
      void invalidateIssueCollections(client, issue ? [{ id, before: snapshot?.before, after: issue }] : undefined)
      void client.invalidateQueries({ queryKey: ISSUE_KEY })
      void client.invalidateQueries({ queryKey: [...TRACKER_KEY, 'timeline', id] })
      if (input.projectId !== undefined || input.statusId !== undefined || input.type !== undefined || input.estimate !== undefined) {
        void client.invalidateQueries({ queryKey: projectsQuery.queryKey })
      }
      if (input.milestoneId !== undefined || snapshot?.before?.milestoneId || issue?.milestoneId) {
        const affected = new Set([snapshot?.before?.projectId, issue?.projectId])
        for (const project of affected) {
          if (project) void client.invalidateQueries({ queryKey: [...TRACKER_KEY, 'milestones', project] })
        }
      }
      if (input.teamId !== undefined || input.statusId !== undefined) void client.invalidateQueries({ queryKey: teamsQuery.queryKey })
      // Estimates, statuses and membership move sprint tallies and charts.
      void client.invalidateQueries({ queryKey: SPRINTS_KEY })
      // Reassignment cancels runs and withdraws requests; an agent's counts and inboxes move.
      if (input.assigneeSub !== undefined) {
        void client.invalidateQueries({ queryKey: INBOX_KEY })
        void client.invalidateQueries({ queryKey: AGENTS_KEY })
      }
    },
  })
}

/** Edits several issues at once (palette on a multi-selection); each is optimistic on its own. */
export function useUpdateIssues() {
  const update = useUpdateIssue()
  return {
    ...update,
    run: (ids: string[], input: UpdateIssueInput, assignee?: Actor | null, parent?: IssueSummary | null, delegator?: Person | null) => Promise.allSettled(ids.map((id) => update.mutateAsync({ id, input, assignee, parent, delegator }))),
  }
}

const invalidateIssues = (client: QueryClient, changes?: IssueChange[]) =>
  Promise.all([
    invalidateIssueCollections(client, changes),
    client.invalidateQueries({ queryKey: ISSUE_KEY }),
    client.invalidateQueries({ queryKey: workspaceQuery.queryKey }),
    client.invalidateQueries({ queryKey: projectsQuery.queryKey }),
    client.invalidateQueries({ queryKey: [...TRACKER_KEY, 'milestones'] }),
    client.invalidateQueries({ queryKey: teamsQuery.queryKey }),
    client.invalidateQueries({ queryKey: SPRINTS_KEY }),
  ])

export function useCreateIssue() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateIssueInput) => trackerApi.issues.create(input),
    onSuccess: (issue) => {
      client.setQueryData(issueQuery(issue.identifier).queryKey, issue)
      void invalidateIssues(client, [{ id: issue.id, before: null, after: issue }])
    },
  })
}

export function useDeleteIssue() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => trackerApi.issues.remove(id),
    onSuccess: (_, id) => void invalidateIssues(client, [{ id, before: cachedIssue(client, id), after: null }]),
  })
}

/** Comment/attachment writes refresh the timeline and the counts shown on rows. */
function useIssueChildMutation<V, R>(issueId: string, mutationFn: (variables: V) => Promise<R>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn,
    onSettled: () => {
      void client.invalidateQueries({ queryKey: timelineQuery(issueId).queryKey })
      void invalidateIssueActivity(client, issueId)
      void client.invalidateQueries({ queryKey: ISSUE_KEY })
    },
  })
}

export const useAddComment = (issueId: string) => useIssueChildMutation(issueId, (body: string) => trackerApi.issues.comment(issueId, body))
export const useEditComment = (issueId: string) => useIssueChildMutation(issueId, ({ id, body }: { id: string; body: string }) => trackerApi.comments.update(id, body))
export const useDeleteComment = (issueId: string) => useIssueChildMutation(issueId, (id: string) => trackerApi.comments.remove(id))
export const useAttach = (issueId: string) => useIssueChildMutation(issueId, (file: File) => trackerApi.issues.attach(issueId, file))
export const useDeleteAttachment = (issueId: string) => useIssueChildMutation(issueId, (id: string) => trackerApi.attachments.remove(id))

// --- views and settings --------------------------------------------------------

export function useViewMutations() {
  const client = useQueryClient()
  const onSuccess = () => void client.invalidateQueries({ queryKey: viewsQuery.queryKey })
  return {
    create: useMutation({
      mutationFn: (input: CreateViewInput) => trackerApi.views.create(input),
      // The caller navigates to the new view at once; its route must find it in the cache.
      onSuccess: (view) => {
        client.setQueryData(viewsQuery.queryKey, (views) => [...(views ?? []).filter((candidate) => candidate.id !== view.id), view])
        onSuccess()
      },
    }),
    update: useMutation({ mutationFn: ({ id, input }: { id: string; input: UpdateViewInput }) => trackerApi.views.update(id, input), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => trackerApi.views.remove(id), onSuccess }),
  }
}

export function useUpdateWorkspace() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: UpdateWorkspaceInput) => trackerApi.workspace.update(input),
    onSuccess: (workspace) => {
      client.setQueryData(workspaceQuery.queryKey, workspace)
      // A new key renames every identifier.
      void invalidateIssues(client)
    },
  })
}

export function useStatusMutations() {
  const client = useQueryClient()
  const onSuccess = () => void client.invalidateQueries({ queryKey: statusesQuery.queryKey })
  return {
    create: useMutation({ mutationFn: (input: { name: string; category: StatusCategory; color?: string }) => trackerApi.statuses.create(input), onSuccess }),
    update: useMutation({ mutationFn: ({ id, input }: { id: string; input: { name?: string; color?: string } }) => trackerApi.statuses.update(id, input), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => trackerApi.statuses.remove(id), onSuccess }),
    reorder: useMutation({
      mutationFn: (ids: string[]) => trackerApi.statuses.reorder(ids),
      onSuccess: (statuses) => client.setQueryData(statusesQuery.queryKey, statuses),
    }),
  }
}

export function useLabelMutations() {
  const client = useQueryClient()
  const onSuccess = () => {
    void client.invalidateQueries({ queryKey: labelsQuery.queryKey })
    void invalidateIssueCollections(client)
  }
  return {
    create: useMutation({ mutationFn: (input: { name: string; color: LabelColor }) => trackerApi.labels.create(input), onSuccess }),
    update: useMutation({ mutationFn: ({ id, input }: { id: string; input: { name?: string; color?: LabelColor } }) => trackerApi.labels.update(id, input), onSuccess }),
    remove: useMutation({ mutationFn: (id: Label['id']) => trackerApi.labels.remove(id), onSuccess }),
  }
}

export function useProjectMutations() {
  const client = useQueryClient()
  const onSuccess = () => void client.invalidateQueries({ queryKey: projectsQuery.queryKey })
  return {
    create: useMutation({
      mutationFn: (input: CreateProjectInput) => trackerApi.projects.create(input),
      // Pickers select the new project at once; it must already be in the cache.
      onSuccess: (project) => {
        client.setQueryData(projectsQuery.queryKey, (projects) => [...(projects ?? []).filter((candidate) => candidate.id !== project.id), project])
        onSuccess()
      },
    }),
    update: useMutation({
      mutationFn: ({ id, input }: { id: string; input: UpdateProjectInput }) => trackerApi.projects.update(id, input),
      onSuccess: (project) => {
        client.setQueryData(projectsQuery.queryKey, (projects) => (projects ?? []).map((candidate) => (candidate.id === project.id ? project : candidate)))
        onSuccess()
      },
    }),
    remove: useMutation({ mutationFn: (id: Project['id']) => trackerApi.projects.remove(id), onSuccess }),
  }
}

/** Sprint writes refresh every sprint, chart and issue list (start re-dates; close and delete move members). */
export function useSprintMutations() {
  const client = useQueryClient()
  const onSuccess = () => void Promise.all([client.invalidateQueries({ queryKey: SPRINTS_KEY }), invalidateIssueCollections(client), client.invalidateQueries({ queryKey: ISSUE_KEY })])
  return {
    create: useMutation({
      mutationFn: (input: CreateSprintInput) => trackerApi.sprints.create(input),
      // The caller may navigate to the new sprint at once.
      onSuccess: (sprint) => {
        client.setQueryData(sprintQuery(sprint.id).queryKey, sprint)
        onSuccess()
      },
    }),
    update: useMutation({ mutationFn: ({ id, input }: { id: string; input: UpdateSprintInput }) => trackerApi.sprints.update(id, input), onSuccess }),
    start: useMutation({ mutationFn: (id: string) => trackerApi.sprints.start(id), onSuccess }),
    close: useMutation({ mutationFn: ({ id, moveIncompleteTo }: { id: string; moveIncompleteTo: string | null }) => trackerApi.sprints.close(id, moveIncompleteTo), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => trackerApi.sprints.remove(id), onSuccess }),
  }
}

// --- agents and their work -------------------------------------------------------

/** Answers, withdrawals and canceled runs move issues (status, run, request counts), timelines, the inbox and agents' counts. */
const invalidateAgentWork = (client: QueryClient, issue?: IssueRef) =>
  Promise.all([
    issue ? invalidateIssueActivity(client, issue.id, issue.statusId) : invalidateIssueCollections(client),
    client.invalidateQueries({ queryKey: ISSUE_KEY }),
    client.invalidateQueries({ queryKey: [...TRACKER_KEY, 'timeline'] }),
    client.invalidateQueries({ queryKey: INBOX_KEY }),
    client.invalidateQueries({ queryKey: AGENTS_KEY }),
    client.invalidateQueries({ queryKey: REQUESTS_KEY }),
    client.invalidateQueries({ queryKey: [...TRACKER_KEY, 'run'] }),
    client.invalidateQueries({ queryKey: teamsQuery.queryKey }),
    client.invalidateQueries({ queryKey: projectsQuery.queryKey }),
    client.invalidateQueries({ queryKey: SPRINTS_KEY }),
  ])

export type AnswerEdit = { id: string; input: AnswerInput; /** One per click: a repeated send replays the first answer. */ idempotencyKey: string }

export function useAnswerRequest() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ id, input, idempotencyKey }: AnswerEdit) => trackerApi.requests.answer(id, input, idempotencyKey),
    onSettled: (request) => void invalidateAgentWork(client, request?.issue),
  })
}

export function useWithdrawRequest() {
  const client = useQueryClient()
  return useMutation({ mutationFn: (id: string) => trackerApi.requests.withdraw(id), onSettled: (request) => void invalidateAgentWork(client, request?.issue) })
}

export function useCancelRun() {
  const client = useQueryClient()
  return useMutation({ mutationFn: (id: string) => trackerApi.runs.cancel(id), onSettled: (run) => void invalidateAgentWork(client, run?.issue) })
}

/** Acknowledging drops the items from the inbox at once; a failure brings them back. */
export function useAckInbox() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: InboxAck) => trackerApi.inbox.ack(input),
    onMutate: async (input) => {
      await client.cancelQueries({ queryKey: INBOX_KEY })
      const before = client.getQueryData(inboxQuery.queryKey)
      client.setQueryData(inboxQuery.queryKey, (items) =>
        (items ?? []).filter((item) => !(item.kind === 'answer' && input.answers?.includes(item.request.id)) && !(item.kind === 'mention' && input.mentions?.includes(item.comment.id)))
      )
      return { before }
    },
    onError: (_error, _input, snapshot) => client.setQueryData(inboxQuery.queryKey, snapshot?.before),
    onSettled: () => void client.invalidateQueries({ queryKey: INBOX_KEY }),
  })
}

export function useAgentMutations() {
  const client = useQueryClient()
  return {
    create: useMutation({ mutationFn: (input: CreateAgentInput) => trackerApi.agents.create(input), onSuccess: () => void client.invalidateQueries({ queryKey: AGENTS_KEY }) }),
    // Disabling cancels the agent's runs: every board and inbox moves.
    update: useMutation({ mutationFn: ({ id, input }: { id: string; input: UpdateAgentInput }) => trackerApi.agents.update(id, input), onSuccess: () => void invalidateAgentWork(client) }),
  }
}
