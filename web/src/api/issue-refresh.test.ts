import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { trackerRoutes } from '../dev/mock-tracker'
import { issueGroupsQuery } from './issue-groups'
import { invalidateIssueCollections, issueEventsQuery } from './issue-refresh'
import { issuePreviewQuery, issuesQuery, meQuery, workspaceQuery } from './queries'
import { createTrackerApi, trackerApi, TrackerApiError, type IssuePage } from './tracker'

const serve = async (input: string, init: RequestInit) => {
  const url = new URL(input, 'http://tracker.test')
  return (await trackerRoutes(new Request(url, init), url)) ?? new Response(null, { status: 404 })
}
const api = createTrackerApi(serve, () => false)
let client: QueryClient
const restore: Array<() => void> = []

beforeEach(async () => {
  await serve('/api/tracker/v1/__mock/reset', { method: 'POST' })
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(meQuery.queryKey, await api.me())
  client.setQueryData(workspaceQuery.queryKey, await api.workspace.get())
  const get = spyOn(trackerApi.issues, 'get').mockImplementation(api.issues.get)
  const list = spyOn(trackerApi.issues, 'list').mockImplementation(api.issues.list)
  restore.push(() => get.mockRestore(), () => list.mockRestore())
})

afterEach(() => {
  for (const undo of restore.splice(0)) undo()
  client.clear()
})

function watchEvents() {
  const events = spyOn(trackerApi, 'events').mockImplementation(api.events)
  restore.push(() => events.mockRestore())
  const workspace = client.getQueryData(workspaceQuery.queryKey)!
  const me = client.getQueryData(meQuery.queryKey)!
  return { events, poll: () => client.fetchQuery(issueEventsQuery(workspace.id, me.sub)) }
}

describe('issue collection refresh', () => {
  test('concurrent first reads share a head before their snapshots; idle polls keep the pages and a new viewer starts from now', async () => {
    const { events, poll } = watchEvents()
    const head = await api.events()
    const list = issuesQuery({}, 'number')
    const preview = issuePreviewQuery({ reporter: ['me'] }, 'priority', 6)
    const [pages, queue] = await Promise.all([client.fetchInfiniteQuery(list), client.fetchQuery(preview)])
    expect(events).toHaveBeenCalledTimes(1)
    expect(events.mock.calls[0]?.[0]?.after).toBeUndefined()
    await poll()
    expect(events.mock.calls[1]?.[0]?.after).toBe(head.next)
    expect(client.getQueryData(list.queryKey) === pages).toBe(true)
    expect(client.getQueryData(preview.queryKey) === queue).toBe(true)
    expect(client.getQueryState(list.queryKey)?.isInvalidated).toBe(false)
    expect(client.getQueryState(preview.queryKey)?.isInvalidated).toBe(false)
    await client.fetchQuery(issueEventsQuery(client.getQueryData(workspaceQuery.queryKey)!.id, 'another-viewer'))
    expect(events.mock.calls[2]?.[0]?.after).toBeUndefined()
  })

  test('moving a row refreshes its previous and next groups, not another expanded story; deletion retains the paged shape', async () => {
    const { poll } = watchEvents()
    const [source, target, other] = await Promise.all(['APT-34', 'APT-35', 'APT-36'].map(api.issues.get))
    const issue = await api.issues.create({ type: 'task', title: 'Move this work', parentId: source.id })
    const [from, to, untouched] = [source, target, other].map(({ id }) => issuesQuery({ story: [id] }, 'number'))
    const rollup = issueGroupsQuery({ story: [source.id] }, 'status')
    const groups = await api.issues.groups('status', { story: [source.id] })
    client.setQueryData(rollup.queryKey, groups)
    await Promise.all([from, to, untouched].map((query) => client.fetchInfiniteQuery(query)))
    await api.issues.update(issue.id, { parentId: target.id })
    await poll()
    expect(client.getQueryState(from.queryKey)?.isInvalidated).toBe(true)
    expect(client.getQueryState(to.queryKey)?.isInvalidated).toBe(true)
    expect(client.getQueryState(untouched.queryKey)?.isInvalidated).toBe(false)
    expect(client.getQueryState(rollup.queryKey)?.isInvalidated).toBe(true)
    expect(client.getQueryData(rollup.queryKey) === groups).toBe(true)
    const moved = await client.fetchInfiniteQuery(to)
    expect(moved.pages[0].items.some((row) => row.id === issue.id)).toBe(true)
    await api.issues.remove(issue.id)
    await poll()
    expect(client.getQueryState(untouched.queryKey)?.isInvalidated).toBe(false)
    const deleted = await client.fetchInfiniteQuery(to)
    expect(deleted.pages[0].items.some((row) => row.id === issue.id)).toBe(false)
    expect(deleted.pageParams).toEqual([null])
  })

  test('a status event invalidates the source and destination columns without reloading another column', async () => {
    const { poll } = watchEvents()
    const issue = await api.issues.get('APT-5')
    const [dest, other] = (await api.statuses.list()).filter((status) => status.id !== issue.statusId)
    const [from, to, untouched] = [issue.statusId, dest.id, other.id].map((id) => issuesQuery({ status: [id], q: issue.identifier }, 'number'))
    await Promise.all([from, to, untouched].map((query) => client.fetchInfiniteQuery(query)))
    await api.issues.update(issue.id, { statusId: dest.id })
    await poll()
    expect(client.getQueryState(from.queryKey)?.isInvalidated).toBe(true)
    expect(client.getQueryState(to.queryKey)?.isInvalidated).toBe(true)
    expect(client.getQueryState(untouched.queryKey)?.isInvalidated).toBe(false)
  })

  test('reassigning responsibility updates the old and new team queues, not another team in the same project', async () => {
    const { poll } = watchEvents()
    const [a, b, c] = await Promise.all(['Alpha', 'Bravo', 'Charlie'].map((name) => api.teams.create({ name })))
    const project = await api.projects.create({ name: 'Shared project' })
    const issue = await api.issues.create({ title: 'Assign me', type: 'task', projectId: project.id, teamId: a.id })
    const lists = [a, b, c].map(({ id }) => issuesQuery({ team: [id], project: [project.id] }, 'priority'))
    await Promise.all(lists.map((list) => client.fetchInfiniteQuery(list)))
    await api.issues.update(issue.id, { teamId: b.id })
    await poll()
    expect(lists.map((list) => client.getQueryState(list.queryKey)?.isInvalidated)).toEqual([true, true, false])
  })

  test('a milestone move refreshes both affected lists but not an unrelated milestone in the same project', async () => {
    const { poll } = watchEvents()
    const { id } = await api.projects.create({ name: 'Release' })
    const stages = await Promise.all(['Alpha', 'Beta', 'Launch'].map((name) => api.projects.createMilestone(id, { name })))
    const issue = await api.issues.create({ type: 'task', title: 'Docs', projectId: id, milestoneId: stages[0].id })
    const lists = stages.map((stage) => issuesQuery({ project: [id], milestone: [stage.id] }, 'updated'))
    await Promise.all(lists.map((list) => client.fetchInfiniteQuery(list)))
    await api.issues.update(issue.id, { milestoneId: stages[1].id })
    await poll()
    expect(lists.map((list) => client.getQueryState(list.queryKey)?.isInvalidated)).toEqual([true, true, false])
    expect((await client.fetchInfiniteQuery(lists[1])).pages[0].items.map((item) => item.id)).toEqual([issue.id])
  })

  test('a failed initial event read does not block browsing and recovery reconciles the unobserved window', async () => {
    const { events, poll } = watchEvents()
    events.mockRejectedValueOnce(new TrackerApiError(503, undefined))
    const list = issuesQuery({ q: 'Created before the cursor was available' }, 'number')
    const snapshot = await client.fetchInfiniteQuery(list)
    const issue = await api.issues.create({ type: 'task', title: 'Created before the cursor was available' })
    expect(snapshot.pages[0].items.some((row) => row.id === issue.id)).toBe(false)
    await poll()
    expect(client.getQueryState(list.queryKey)?.isInvalidated).toBe(true)
    const refreshed = await client.fetchInfiniteQuery(list)
    expect(refreshed.pages[0].items.some((row) => row.id === issue.id)).toBe(true)
  })

  test('a cursor gap reanchors at the head and reconciles without draining history', async () => {
    const { events, poll } = watchEvents()
    const preview = issuePreviewQuery({}, 'updated', 6)
    await client.fetchQuery(preview)
    events.mockResolvedValueOnce({ next: 400, items: [] }).mockResolvedValueOnce({ next: 900, items: [] })
    expect(await poll()).toBe(900)
    expect(events).toHaveBeenCalledTimes(3)
    expect(events.mock.calls[2]?.[0]?.after).toBeUndefined()
    expect(client.getQueryState(preview.queryKey)?.isInvalidated).toBe(true)
    events.mockResolvedValueOnce({ next: 900, items: [] })
    await poll()
    expect(events.mock.calls[3]?.[0]?.after).toBe(900)
  })

  test('a slow initial snapshot cannot consume an invalidation for a new issue', async () => {
    const { promise: slow, resolve: release } = Promise.withResolvers<IssuePage>()
    const filter = { q: 'Arrived during initial load' }
    const preview = issuePreviewQuery(filter, 'updated', 6)
    let first = true
    const observer = new QueryObserver(client, {
      ...preview,
      queryFn: () => {
        if (!first) return api.issues.list({ filter, limit: 6, sort: 'updated' })
        first = false
        return slow
      },
    })
    const unsubscribe = observer.subscribe(() => {})
    try {
      const latest = await api.issues.create({ type: 'task', title: 'Arrived during initial load' })
      const refresh = invalidateIssueCollections(client, [{ id: latest.id, before: null, after: latest }])
      release({ items: [], nextCursor: null })
      await refresh
      expect(observer.getCurrentResult().data?.items.some((issue) => issue.id === latest.id)).toBe(true)
    } finally {
      unsubscribe()
    }
  })
})
