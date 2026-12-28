import { beforeEach, expect, test } from 'bun:test'
import { issueSearch, type Issue, type IssuePage, type Project, type Status } from '../../api/tracker'
import { trackerRoutes } from '../../dev/mock-tracker'
import { PRIORITIES } from '../../model/issues'
import { HOME_QUEUES, type HomeQueueId } from './queues'

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const url = new URL(`/api/tracker/v1${path}`, 'http://mock.test')
  const response = await trackerRoutes(new Request(url, { method, body: body === undefined ? undefined : JSON.stringify(body) }), url)
  expect(response?.ok, `${method} ${path}`).toBe(true)
  return (await response!.json()) as T
}

/** Everything in the queue, as its "See all" link lists it. */
async function queue(id: HomeQueueId) {
  const { filter, sort } = HOME_QUEUES.find((candidate) => candidate.id === id)!
  return (await call<IssuePage>('GET', `/issues${issueSearch({ filter, sort, limit: 200 })}`)).items
}
const statuses = async () => (await call<{ items: Status[] }>('GET', '/statuses')).items
const identifiers = (issues: { identifier: string }[]) => issues.map((issue) => issue.identifier).sort()

beforeEach(() => call('POST', '/__mock/reset'))

test('decisions hold every open issue with an unanswered request, and drop it once the issue is closed', async () => {
  expect(identifiers(await queue('decisions'))).toEqual(['APT-1', 'APT-16', 'APT-27'])
  const issue = await call<Issue>('GET', '/issues/APT-1')
  const canceled = (await statuses()).find((status) => status.category === 'canceled')!
  await call('PATCH', `/issues/${issue.id}`, { statusId: canceled.id })
  expect(identifiers(await queue('decisions'))).toEqual(['APT-16', 'APT-27'])
})

test('started work includes review and leaves out the epics and stories above it', async () => {
  const items = await queue('started')
  const names = new Map((await statuses()).map((status) => [status.id, status.name]))
  expect(new Set(items.map((issue) => names.get(issue.statusId)))).toEqual(new Set(['In Progress', 'In Review']))
  expect(items.filter((issue) => issue.type === 'epic' || issue.type === 'story')).toEqual([])
})

test('next holds planned work only, highest priority first', async () => {
  const items = await queue('next')
  const unstarted = new Set((await statuses()).filter((status) => status.category === 'unstarted').map((status) => status.id))
  expect(items.length).toBeGreaterThan(1)
  expect(items.every((issue) => unstarted.has(issue.statusId))).toBe(true)
  const ranks = items.map((issue) => PRIORITIES.indexOf(issue.priority))
  expect(ranks).toEqual([...ranks].sort((a, b) => a - b))
})

test('a project scope narrows a queue to that project', async () => {
  const project = await call<Project>('POST', '/projects', { name: 'Home scope', color: 'blue' })
  const [picked] = await queue('next')
  await call('PATCH', `/issues/${picked!.id}`, { projectId: project.id })
  const { filter, sort } = HOME_QUEUES.find((candidate) => candidate.id === 'next')!
  const scoped = await call<IssuePage>('GET', `/issues${issueSearch({ filter: { ...filter, project: [project.id] }, sort })}`)
  expect(identifiers(scoped.items)).toEqual([picked!.identifier])
})
