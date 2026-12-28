import { describe, expect, test } from 'bun:test'
import type { IssueGroupSummary } from '../../api/issue-groups'
import type { Filter, IssueSummary, Sprint, Status } from '../../api/tracker'
import { ZERO_TALLY } from '../../model/sprints'
import { firstNewIssue, groupFilter, issueTotals, sectionPlans, statusColumns } from './issue-sections'

const progress = { completed: 1, total: 2, points: { completed: 2, total: 5 } }
const now = '2026-10-01T00:00:00.000Z'
const issue = (number: number, statusId = 'todo'): IssueSummary => ({
  id: `i${number}`, identifier: `APT-${number}`, number, title: `Issue ${number}`, type: 'task', priority: 'none', statusId,
  assignee: null, reporter: { sub: 'alex', name: 'Alex', kind: 'person' }, delegator: null, activeRun: null, openRequestCount: 0,
  labelIds: [], projectId: null, teamId: null, milestoneId: null, parent: null, epic: null, story: null, progress: null, estimate: null, sprint: null,
  dueOn: null, report: null, commentCount: 0, attachmentCount: 0, createdAt: now, updatedAt: now, completedAt: null,
})
const epic = (number: number, count: number): IssueGroupSummary => ({
  key: `i${number}`, header: { ...issue(number), type: 'epic', projectId: 'other', progress }, count, byStatus: { todo: count }, progress,
})
const sprint = (number: number, state: Sprint['state']): Sprint => ({
  id: `s${number}`, number, name: `Sprint ${number}`, goal: '', state, lengthWeeks: 1, startsOn: '2026-10-01', endsOn: '2026-10-07',
  startedAt: null, closedAt: null, current: ZERO_TALLY, commitment: null, createdAt: now, updatedAt: now,
})

describe('expanded issue pages', () => {
  test('intersects hierarchy levels, even for none, without dropping the project, caller or other ancestor', () => {
    const filter: Filter = { type: ['epic', 'story', 'bug'], story: ['none', 'i7'], epic: ['none', 'i1'], project: ['here'], reporter: ['me'] }
    expect(groupFilter(filter, 'epic', 'i1')).toEqual({ ...filter, epic: ['i1'], type: ['story', 'bug'] })
    expect(groupFilter(filter, 'story', 'none')).toEqual({ ...filter, story: ['none'], type: ['bug'] })
    expect(groupFilter(filter, 'epic', 'i2')).toBeNull()
    expect(groupFilter({ type: ['story', 'epic'] }, 'story', 'none')).toBeNull()
    expect(groupFilter({}, 'story', 'none')).toEqual({ story: ['none'], type: ['bug', 'feature', 'task'] })
  })

  test('header-only and collapsed groups have no page; totals include unopened lanes, with a no-epic drop target last', () => {
    const summaries = [epic(10, 105), epic(3, 50), epic(1, 0), epic(2, 3)]
    const plans = sectionPlans(summaries, 'epic', 'board', { project: ['here'] }, [], { 'epic:i2': true })
    expect(plans.map(({ key }) => key)).toEqual(['i1', 'i2', 'i3', 'i10', 'none'])
    expect(plans.filter(({ filter }) => filter).map(({ key }) => key)).toEqual(['i3'])
    expect(plans[2]!.filter).toMatchObject({ project: ['here'], epic: ['i3'] })
    expect(issueTotals(plans)).toEqual({ count: 158, byStatus: { todo: 158 } })
    const list = sectionPlans(summaries, 'epic', 'list', {}, [], { 'epic:i10': false })
    expect(list.at(-1)?.filter?.epic).toEqual(['i10'])
  })

  test('keeps empty open sprints, closed matches and the backlog; resolves active without widening a sprint filter', () => {
    const sprints = [sprint(3, 'active'), sprint(4, 'planned'), sprint(2, 'closed'), sprint(1, 'closed')]
    const summaries = ['none', 's2', 's3'].map((key) => ({ key, header: null, count: 4, byStatus: { todo: 4 }, progress }))
    const filter: Filter = { sprint: ['active', 's2', 'none'], type: ['story'], assignee: ['me'] }
    const plans = sectionPlans(summaries, 'sprint', 'list', filter, sprints, { 'sprint:none': false })
    expect(plans.map(({ key }) => key)).toEqual(['s3', 's4', 's2', 'none'])
    expect(plans.map(({ filter }) => filter?.sprint)).toEqual([['s3'], undefined, ['s2'], ['none']])
    expect(plans[0]!.filter).toEqual({ ...filter, sprint: ['s3'] })
    expect(plans.at(-1)?.progress.points.total).toBe(5)
    expect(groupFilter({ sprint: ['active'] }, 'sprint', 's2', 's3')).toBeNull()
  })

  test('keyboard paging reaches a new card inserted before the previous tail; a failed page keeps focus', () => {
    const old = issue(7, 'done')
    const first = issue(8, 'done')
    const earlierColumn = issue(9, 'todo')
    expect(firstNewIssue([old, first, earlierColumn], [earlierColumn, old, first], 1)).toBe(earlierColumn)
    expect(firstNewIssue([old], [old], 1)).toBeUndefined()
  })

  test('flat board totals include unloaded work; empty columns remain targets and paged rows retain server order', () => {
    const statuses: Status[] = [
      { id: 'todo', name: 'Todo', category: 'unstarted', position: 0, color: 'gray' },
      { id: 'done', name: 'Done', category: 'completed', position: 1, color: 'green' },
      { id: 'canceled', name: 'Canceled', category: 'canceled', position: 2, color: 'gray' },
    ]
    const summaries: IssueGroupSummary[] = [
      { key: 'todo', header: null, count: 48, byStatus: { todo: 48 }, progress },
      { key: 'done', header: null, count: 82, byStatus: { done: 82 }, progress },
    ]
    const [plan] = sectionPlans(summaries, 'none', 'board', {}, [], {})
    expect(plan!.count).toBe(130)
    const columns = statusColumns(statuses, [issue(7), issue(9, 'done'), issue(1)], plan!.byStatus)
    expect(columns.map(({ count, issues }) => [count, issues.map((row) => row.number)])).toEqual([[48, [7, 1]], [82, [9]], [0, []]])
  })
})
