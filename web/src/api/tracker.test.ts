import { beforeEach, describe, expect, test } from 'bun:test'
import { trackerRoutes } from '../dev/mock-tracker'
import { listHref, parseFilterParam } from '../routes/paths'
import { applyIssuePatch, retryQuery } from './queries'
import { createTrackerApi, isTrackerError, issueSearch, TrackerApiError } from './tracker'

type Call = { input: string; init: RequestInit }

/** The client wired to the in-repo mock, recording every request it sends. */
function mockApi() {
  const calls: Call[] = []
  const api = createTrackerApi(async (input, init) => {
    calls.push({ input, init })
    const url = new URL(input, 'http://tracker.test')
    return (await trackerRoutes(new Request(url, init), url)) ?? new Response(null, { status: 404 })
  }, () => false)
  return { api, calls }
}

async function rejection(promise: Promise<unknown>): Promise<TrackerApiError> {
  try {
    await promise
  } catch (error) {
    if (error instanceof TrackerApiError) return error
    throw error
  }
  throw new Error('expected the call to fail')
}

beforeEach(async () => {
  const url = new URL('http://tracker.test/api/tracker/v1/__mock/reset')
  await trackerRoutes(new Request(url, { method: 'POST' }), url)
})

describe('tracker API client', () => {
  test('reads go to same-origin /api/tracker/v1 without a token; the filter travels as JSON', async () => {
    const { api, calls } = mockApi()
    await api.me()
    const page = await api.issues.list({ filter: { type: ['bug'], q: '' as never }, sort: 'priority', limit: 5 })
    expect(page.items).toHaveLength(5)
    await api.issues.list({ filter: {}, cursor: page.nextCursor })
    expect(calls.map((call) => call.input)).toEqual([
      '/api/tracker/v1/me',
      `/api/tracker/v1/issues?filter=${encodeURIComponent('{"type":["bug"],"q":""}')}&sort=priority&limit=5`,
      `/api/tracker/v1/issues?cursor=${page.nextCursor}`,
    ])
    for (const call of calls) {
      expect(call.init.credentials).toBe('same-origin')
      expect(new Headers(call.init.headers).has('Authorization')).toBe(false)
    }
    expect(issueSearch({ filter: {} })).toBe('')
  })

  test('retrying a document creation after a lost response does not create another copy', async () => {
    const { api } = mockApi()
    const project = await api.projects.create({ name: 'Launch' })
    const input = { title: 'Protocol', kind: 'decision' as const, body: 'Keep history.' }
    const first = await api.projects.createDocument(project.id, input, 'save-1')
    expect(await api.projects.createDocument(project.id, input, 'save-1')).toEqual(first)
    expect((await api.projects.documents(project.id)).map((doc) => doc.id)).toEqual([first.id])
    expect((await rejection(api.projects.createDocument(project.id, { ...input, title: 'Different' }, 'save-1'))).status).toBe(409)
  })

  test('an older document snapshot cannot overwrite a newer decision, including after restoring old text', async () => {
    const { api } = mockApi()
    const { id } = await api.projects.create({ name: 'Sharing plans' })
    const first = await api.projects.createDocument(id, { title: 'Rollout', body: 'Private beta', kind: 'design' })
    const second = await api.projects.updateDocument(id, first.id, { expectedRevision: first.revision, body: 'Staged release', kind: 'decision' })
    const older = await api.projects.revision(id, first.id, first.revision)
    const restored = await api.projects.updateDocument(id, first.id, { expectedRevision: second.revision, body: older.body, kind: older.kind })
    expect(restored.revision).toBe(3)
    const stale = await rejection(api.projects.updateDocument(id, first.id, { expectedRevision: first.revision, body: 'Stale edit' }))
    expect(stale.status).toBe(409)
    expect(await api.projects.document(id, first.id)).toMatchObject({ revision: 3, body: first.body, kind: 'design' })
    const oldPage = await api.projects.revisions(id, first.id, restored.revision)
    expect(oldPage.items.map((entry) => entry.revision)).toEqual([2, 1])
    expect(oldPage.items.every((entry) => !('body' in entry))).toBe(true)
    expect(await api.projects.revision(id, first.id, second.revision)).toMatchObject({ body: 'Staged release', kind: 'decision' })
  })

  test('a scoped tree keeps out-of-project headers, counts sub-tasks, and separates direct work from story work', async () => {
    const { api } = mockApi()
    const project = await api.projects.create({ name: 'Scoped tree', color: 'blue' })
    const epic = await api.issues.create({ title: 'Outcome', type: 'epic' })
    const story = await api.issues.create({ title: 'Story', type: 'story', parentId: epic.id })
    const task = await api.issues.create({ title: 'Root task', type: 'task', parentId: story.id })
    const done = (await api.statuses.list()).find((s) => s.category === 'completed')!
    const canceled = (await api.statuses.list()).find((s) => s.category === 'canceled')!
    const scoped = { type: 'task' as const, projectId: project.id }
    await api.issues.create({ ...scoped, title: 'Completed sub-task', parentId: task.id, statusId: done.id, estimate: 'M' })
    await api.issues.create({ ...scoped, title: 'Dropped', parentId: epic.id, statusId: canceled.id })
    const filter = { project: [project.id] }
    const groups = await api.issues.groups('epic', filter)
    expect(groups).toMatchObject([{
      key: epic.id, header: { id: epic.id, progress: { total: 2 } }, count: 2,
      byStatus: { [done.id]: 1, [canceled.id]: 1 },
      progress: { total: 1, completed: 1, points: { total: 3, completed: 3 } },
    }])
    expect(await api.issues.groups('story', { ...filter, epic: [epic.id] })).toMatchObject([
      { key: story.id, header: { id: story.id }, count: 1, progress: { completed: 1 } },
      { key: 'none', header: null, count: 1, progress: { total: 0 } },
    ])
    expect(await api.issues.groups('sprint', filter)).toMatchObject([{ key: 'none', count: 2, progress: { total: 1 } }])
    const statuses = await api.issues.groups('status', { ...filter, reporter: ['me'], category: ['completed'] })
    expect(statuses).toMatchObject([{ key: done.id, header: null, count: 1, byStatus: { [done.id]: 1 } }])
    expect(await api.issues.groups('epic', { ...filter, category: ['started'] })).toEqual([])
  })

  test('the reporter filter travels as JSON, survives the page URL, and a bad one is a field error', async () => {
    const { api, calls } = mockApi()
    const page = await api.issues.list({ filter: { reporter: ['me'] }, sort: 'created' })
    expect(calls.at(-1)?.input).toBe(`/api/tracker/v1/issues?filter=${encodeURIComponent('{"reporter":["me"]}')}&sort=created`)
    expect(page.items.length).toBeGreaterThanOrEqual(8)
    expect(page.items.every((issue) => issue.reporter.sub === 'dev-alex')).toBe(true)
    const href = listHref('/reported', { filter: { reporter: ['me', 'dev-sam'], type: ['bug'] }, project: 'P1' })
    const search = new URLSearchParams(href.slice(href.indexOf('?') + 1))
    expect(parseFilterParam(search.get('filter') ?? undefined)).toEqual({ reporter: ['me', 'dev-sam'], type: ['bug'] })
    expect(search.get('project')).toBe('P1')
    const error = await rejection(api.issues.list({ filter: { reporter: [''] } }))
    expect(error).toMatchObject({ status: 400, code: 'invalid' })
    expect(error.issues?.[0]?.path).toBe('filter.reporter')
  })

  test('writes send JSON; uploads send multipart without a JSON content type; deletes answer 204', async () => {
    const { api, calls } = mockApi()
    const issue = await api.issues.create({ title: 'New', type: 'task' })
    expect(new Headers(calls.at(-1)?.init.headers).get('Content-Type')).toBe('application/json')
    expect(calls.at(-1)?.init.body).toBe(JSON.stringify({ title: 'New', type: 'task' }))
    const attachment = await api.issues.attach(issue.id, new File(['hello'], 'note.txt', { type: 'text/plain' }))
    expect(attachment.filename).toBe('note.txt')
    expect(calls.at(-1)?.init.body).toBeInstanceOf(FormData)
    expect(new Headers(calls.at(-1)?.init.headers).has('Content-Type')).toBe(false)
    expect((await api.issues.timeline(issue.id)).map((item) => item.kind === 'activity' && item.activity.field)).toEqual(['created', 'attachment'])
    expect(await api.attachments.remove(attachment.id)).toBeUndefined()
    expect(calls.at(-1)?.init.method).toBe('DELETE')
  })

  test('errors keep the code and field issues; unanswered calls are transient and retried, answers are final', async () => {
    const { api } = mockApi()
    const invalid = await rejection(api.issues.create({ title: 'x', type: 'bug' }))
    expect(invalid).toMatchObject({ status: 400, code: 'invalid', transient: false })
    expect(invalid.issues[0]?.path).toBe('report')
    expect(isTrackerError(await rejection(api.issues.get('APT-999')), 'not_found')).toBe(true)
    expect(retryQuery(0, invalid)).toBe(false)

    const offline = createTrackerApi(() => Promise.reject(new Error('offline')), () => false)
    const unanswered = await rejection(offline.me())
    expect(unanswered).toMatchObject({ status: 0, transient: true })
    expect(retryQuery(0, unanswered)).toBe(true)
    const proxy = createTrackerApi(async () => new Response('<html>bad gateway</html>', { status: 502 }), () => false)
    expect(await rejection(proxy.me())).toMatchObject({ status: 502, code: 'unknown', transient: true })
    const store = createTrackerApi(async () => Response.json({ error: 'tracker_store_unavailable', message: 'database unreachable' }, { status: 503 }), () => false)
    expect(await rejection(store.me())).toMatchObject({ status: 503, code: 'tracker_store_unavailable', transient: false })
  })

  test('optimistic patch: changed fields only; clearing the assignee or picking one shows at once', async () => {
    const { api } = mockApi()
    const issue = await api.issues.get('APT-2')
    const person = { sub: 'dev-jordan', name: 'Jordan Lee', kind: 'person' as const }
    const next = applyIssuePatch(issue, { statusId: 'S', priority: 'low', labelIds: [], assigneeSub: person.sub }, person)
    expect(next).toMatchObject({ statusId: 'S', priority: 'low', labelIds: [], assignee: person, title: issue.title, description: issue.description })
    expect(applyIssuePatch(issue, { assigneeSub: null }).assignee).toBeNull()
    // Delegating to an agent shows the delegator at once; any reassignment drops the run the server cancels.
    const agent = { sub: 'agent:A1', name: 'Astra', kind: 'agent' as const, agent: { id: 'A1', handle: 'astra', owner: { sub: 'dev-sam', name: 'Sam Rivera' }, disabled: false } }
    const delegated = applyIssuePatch(issue, { assigneeSub: agent.sub }, agent, undefined, undefined, { sub: 'dev-alex', name: 'Alex Chen' })
    expect(delegated).toMatchObject({ assignee: agent, delegator: { sub: 'dev-alex' }, activeRun: null })
    expect(applyIssuePatch(delegated, { assigneeSub: 'dev-sam' }, { sub: 'dev-sam', name: 'Sam Rivera', kind: 'person' })).toMatchObject({ delegator: null, activeRun: null })
    expect(applyIssuePatch(issue, { projectId: 'P' }).projectId).toBe('P')
    const teamIssue = applyIssuePatch({ ...issue, projectId: 'P', assignee: person }, { teamId: 'team' })
    expect(teamIssue).toMatchObject({ teamId: 'team', projectId: 'P', assignee: person })
    expect(applyIssuePatch(teamIssue, { teamId: null })).toMatchObject({ teamId: null, projectId: 'P', assignee: person })
    expect(applyIssuePatch({ ...issue, projectId: 'P' }, { projectId: null }).projectId).toBeNull()
    expect(applyIssuePatch({ ...issue, projectId: 'P' }, { title: 'x' }).projectId).toBe('P')
    expect(issue.statusId).not.toBe('S')
  })

  test('project moves clear only the previous milestone, preserving unrelated team and personal ownership', async () => {
    const { api } = mockApi()
    const project = await api.projects.create({ name: 'First launch' })
    const other = await api.projects.create({ name: 'Next launch' })
    const team = await api.teams.create({ name: 'Product' })
    const milestone = await api.projects.createMilestone(project.id, { name: 'Early access' })
    const next = await api.projects.createMilestone(other.id, { name: 'Launch' })
    const work = await api.issues.create({ title: 'Onboarding', type: 'task', projectId: project.id, teamId: team.id, milestoneId: milestone.id, assigneeSub: 'dev-sam' })
    expect(applyIssuePatch(work, { projectId: project.id }).milestoneId).toBe(milestone.id)
    expect(applyIssuePatch(work, { projectId: null }).milestoneId).toBeNull()
    expect(applyIssuePatch(work, { projectId: other.id })).toMatchObject({ milestoneId: null, teamId: team.id, assignee: { sub: 'dev-sam' } })
    const change = { projectId: other.id, milestoneId: next.id }
    const moved = await api.issues.update(work.id, change)
    expect(moved).toMatchObject({ projectId: other.id, milestoneId: next.id, teamId: team.id })
    expect(applyIssuePatch(work, change).milestoneId).toBe(moved.milestoneId)
  })

  test('optimistic parent: the derived epic and story follow the picked parent; clearing it clears both', async () => {
    const { api } = mockApi()
    const task = await api.issues.get('APT-5')
    const [epic, story, parentTask] = await Promise.all([api.issues.get('APT-32'), api.issues.get('APT-35'), api.issues.get('APT-3')])
    expect(task).toMatchObject({ parent: null, epic: null, story: null })
    const ref = (issue: typeof epic) => ({ id: issue.id, identifier: issue.identifier, title: issue.title, statusId: issue.statusId })
    expect(applyIssuePatch(task, { parentId: story.id }, undefined, story)).toMatchObject({ parent: ref(story), story: ref(story), epic: story.epic })
    expect(applyIssuePatch(task, { parentId: epic.id }, undefined, epic)).toMatchObject({ parent: ref(epic), epic: ref(epic), story: null })
    expect(applyIssuePatch(task, { parentId: parentTask.id }, undefined, parentTask)).toMatchObject({ parent: ref(parentTask), epic: parentTask.epic, story: parentTask.story })
    // What the server answers after the write matches the optimistic shape.
    expect(await api.issues.update(task.id, { parentId: story.id })).toMatchObject({ parent: ref(story), story: ref(story), epic: story.epic })
    expect(applyIssuePatch(story, { parentId: null })).toMatchObject({ parent: null, epic: null, story: null })
    expect(listHref('/board', { group: 'epic', project: 'P1' })).toBe('/board?group=epic&project=P1')
  })
})
