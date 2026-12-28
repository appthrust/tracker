import { expect, test } from 'bun:test'
import type { Activity, ActivityField, Milestone, TimelineItem } from '../../api/tracker'
import { isPastMilestone, milestoneChanges, milestoneProjects, withProjects } from './milestone-rules'

const milestone: Milestone = {
  id: 'm1',
  projectId: 'p1',
  name: 'Beta',
  description: ' Keep my spaces ',
  targetDate: '2027-02-01',
  progress: { total: 2, completed: 1, points: { total: 0, completed: 0 } },
  issueCount: 2,
}
const activity = (field: ActivityField, from: unknown, to: unknown): TimelineItem => ({
  kind: 'activity',
  activity: { id: `${field}-${String(to)}`, issueId: 'i1', actor: { sub: 'u1', name: 'Alex', kind: 'person' }, field, from, to, createdAt: '2027-01-01T00:00:00Z' } satisfies Activity,
})

test('an edit sends only changed fields, and clearing the date sends null', () => {
  const same = { name: 'Beta', description: ' Keep my spaces ', targetDate: '2027-02-01' }
  expect(milestoneChanges(milestone, same)).toEqual({})
  expect(milestoneChanges(milestone, { ...same, name: ' Beta ', targetDate: '' })).toEqual({ targetDate: null })
  expect(milestoneChanges(milestone, { ...same, description: '' })).toEqual({ description: '' })
})

test('changing the project drops its milestones but keeps "no milestone" and the other facets', () => {
  const filter = { project: ['p1'], milestone: ['m1', 'none'], q: 'login' }
  expect(withProjects(filter, ['p2'])).toEqual({ project: ['p2'], milestone: ['none'], q: 'login' })
  expect(withProjects({ project: ['p1'], milestone: ['m1'] }, undefined).milestone).toEqual([])
  expect(withProjects(filter, ['p1'])).toBe(filter)
})

test('a milestone is past its date only after that day and while work is left', () => {
  expect(isPastMilestone(milestone, '2027-02-01')).toBe(false)
  expect(isPastMilestone(milestone, '2027-02-02')).toBe(true)
  expect(isPastMilestone({ ...milestone, progress: { ...milestone.progress, completed: 2 } }, '2027-02-02')).toBe(false)
  expect(isPastMilestone({ ...milestone, targetDate: null }, '2027-02-02')).toBe(false)
})

test('history names milestones of earlier projects too, and looks up nothing without a milestone change', () => {
  const moved = activity('project', 'p1', 'p2')
  expect(milestoneProjects([moved], 'p2')).toEqual([])
  expect(milestoneProjects([activity('milestone', null, 'm1'), moved, activity('milestone', 'm1', null)], 'p2')).toEqual(['p2', 'p1'])
  expect(milestoneProjects([activity('milestone', 'm1', null), activity('project', 'p1', null)], null)).toEqual(['p1'])
})
