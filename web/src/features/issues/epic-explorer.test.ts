import { describe, expect, test } from 'bun:test'
import type { IssueGroupSummary } from '../../api/issue-groups'
import type { IssueSummary, IssueType, StatusCategory } from '../../api/tracker'
import { matchesFilter } from '../../model/issues'
import { countOpen, expandedStorageKey, parseExpanded, serializeExpanded, splitGroups, storyBranch, toggleBranch, workFilter } from './epic-explorer'

const CATEGORIES: StatusCategory[] = ['backlog', 'unstarted', 'started', 'completed', 'canceled']
/** One status per category, its id the category's name. */
const statusById = new Map(CATEGORIES.map((category) => [category as string, { category }]))

function group(number: number | null, status: string, byStatus: Record<string, number>): IssueGroupSummary {
  return {
    key: number === null ? 'none' : `id-${number}`,
    header: number === null ? null : ({ id: `id-${number}`, number, statusId: status } as IssueSummary),
    count: Object.values(byStatus).reduce((sum, count) => sum + count, 0),
    byStatus,
    progress: { total: 0, completed: 0, points: { total: 0, completed: 0 } },
  }
}

describe('splitGroups', () => {
  const split = (...groups: IssueGroupSummary[]) => {
    const { open, closed } = splitGroups(groups, statusById)
    return { open: open.map((each) => each.key), closed: closed.map((each) => each.key) }
  }

  test('an open epic stays in sight even when all its work is done', () => {
    expect(split(group(1, 'started', { completed: 4 }), group(2, 'backlog', {}))).toEqual({ open: ['id-1', 'id-2'], closed: [] })
  })

  test('a finished epic is closed only when nothing under it is open', () => {
    expect(split(group(1, 'completed', { completed: 3, canceled: 1 }), group(2, 'canceled', {}), group(3, 'completed', { completed: 3, started: 1 }))).toEqual({ open: ['id-3'], closed: ['id-1', 'id-2'] })
  })

  test('work in a status that has not loaded yet is never hidden', () => {
    expect(split(group(1, 'completed', { brandNew: 1 }))).toEqual({ open: ['id-1'], closed: [] })
    expect(countOpen(group(1, 'completed', { brandNew: 1, completed: 5, unstarted: 2 }), statusById)).toBe(3)
  })

  test('groups follow their number with "none" last', () => {
    expect(split(group(null, '', { started: 1 }), group(12, 'started', {}), group(3, 'started', {}))).toEqual({ open: ['id-3', 'id-12', 'none'], closed: [] })
    expect(split(group(null, '', { completed: 2 }))).toEqual({ open: [], closed: ['none'] })
  })
})

describe('workFilter', () => {
  const issue = (type: IssueType, statusId: string, over: Partial<IssueSummary> = {}) => ({ type, statusId, projectId: 'p1', epic: { id: 'e1' }, story: null, ...over }) as IssueSummary
  const statuses = CATEGORIES.map((category) => ({ id: category, category })) as never
  const matches = (candidate: IssueSummary, state: 'open' | 'closed') => matchesFilter(candidate, workFilter({ project: ['p1'] }, 'e1', 'none', state), { me: 'me', statuses })

  test('open and closed split every work item without overlap', () => {
    for (const category of CATEGORIES) expect([matches(issue('task', category), 'open'), matches(issue('task', category), 'closed')].filter(Boolean)).toHaveLength(1)
  })

  test('an epic\'s "no story" work leaves out its stories, other epics and other projects', () => {
    expect(matches(issue('bug', 'started'), 'open')).toBe(true)
    expect(matches(issue('story', 'started'), 'open')).toBe(false)
    expect(matches(issue('bug', 'started', { epic: null }), 'open')).toBe(false)
    expect(matches(issue('bug', 'started', { projectId: 'p2' }), 'open')).toBe(false)
  })
})

describe('remembered expansion', () => {
  test('survives a reload, and closing an epic keeps its stories open for next time', () => {
    const story = storyBranch('e1', 's1')
    const opened = toggleBranch(toggleBranch(new Set(), 'e1'), story)
    const closed = parseExpanded(serializeExpanded(toggleBranch(opened, 'e1')))
    expect(closed.has('e1')).toBe(false)
    expect(closed.has(story)).toBe(true)
  })

  test('"no story" opens per epic', () => {
    expect(toggleBranch(new Set(), storyBranch('e1', 'none')).has(storyBranch('e2', 'none'))).toBe(false)
  })

  test('people and workspaces do not share it', () => {
    expect(new Set([expandedStorageKey('w1', 'alex'), expandedStorageKey('w1', 'sam'), expandedStorageKey('w2', 'alex')]).size).toBe(3)
  })

  test.each([null, '', '{', '{}', '"e1"', 'null'])('malformed storage %p starts collapsed', (raw) => {
    expect(parseExpanded(raw).size).toBe(0)
  })

  test('drops entries that are not branches', () => {
    expect([...parseExpanded('["e1", 2, null, "", "e2"]')]).toEqual(['e1', 'e2'])
  })

  test('opening many stories never closes the epic they sit in, also after a reload', () => {
    let expanded = toggleBranch(new Set(), 'e1')
    for (let index = 0; index < 1000; index++) expanded = toggleBranch(expanded, storyBranch('e1', `s${index}`))
    expect(expanded.has('e1')).toBe(true)
    expect(parseExpanded(serializeExpanded(expanded))).toEqual(expanded)
  })
})
