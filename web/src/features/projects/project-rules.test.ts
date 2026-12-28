import { expect, test } from 'bun:test'
import type { Filter, Project, View } from '../../api/tracker'
import { isPastTarget, matchesProject, orderProjects, projectChanges, projectViews, readProjects, type ProjectDraft, type ProjectSummary } from './project-rules'

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: id,
  description: '',
  outcome: '',
  targetDate: null,
  phase: null,
  progress: { total: 0, completed: 0, points: { total: 0, completed: 0 } },
  color: 'blue',
  archived: false,
  issueCount: 0,
  openIssueCount: 0,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  ...extra,
})
const draftOf = (source: ProjectSummary, extra: Partial<ProjectDraft> = {}): ProjectDraft => ({
  name: source.name,
  outcome: source.outcome,
  description: source.description,
  color: source.color,
  targetDate: source.targetDate ?? '',
  phase: source.phase ?? '',
  ...extra,
})

test('an edit sends only what changed, and clears a date or phase with null', () => {
  const original = project('p', { outcome: 'Faster setup', description: '  kept as written\n', targetDate: '2026-12-01', phase: 'active' })
  expect(projectChanges(original, draftOf(original))).toEqual({})
  expect(projectChanges(original, draftOf(original, { outcome: '', targetDate: '', phase: '' }))).toEqual({ outcome: '', targetDate: null, phase: null })
  expect(projectChanges(original, draftOf(original, { name: ' Renamed ', outcome: 'Faster setup ' }))).toEqual({ name: 'Renamed' })
})

test('a project from a server without the delivery fields reads as unset, with progress unknown rather than zero', () => {
  const { outcome: _outcome, targetDate: _targetDate, phase: _phase, progress: _progress, ...older } = project('older')
  const [read] = readProjects([older])
  expect(read).toMatchObject({ outcome: '', targetDate: null, phase: null, progress: null })
  expect(matchesProject(read!, 'none', 'older')).toBe(true)
  expect(projectChanges(read!, draftOf(read!, { name: 'Renamed' }))).toEqual({ name: 'Renamed' })
})

test('a project lists only the views filtered to exactly it', () => {
  const view = (id: string, filter: Filter) => ({ id, filter }) as View
  const views = [view('own', { project: ['a'], type: ['bug'] }), view('both', { project: ['a', 'b'] }), view('other', { project: ['b'] }), view('none', { project: ['none'] }), view('all', {})]
  expect(projectViews(views, 'a').map(({ id }) => id)).toEqual(['own'])
})

test('projects without a phase or date keep their place and match "no phase" only', () => {
  const legacy = project('legacy')
  const projects = [project('done', { phase: 'completed' }), legacy, project('undated', { phase: 'active' }), project('later', { phase: 'active', targetDate: '2027-01-01' }), project('soon', { phase: 'active', targetDate: '2026-12-01' })]
  expect(orderProjects(projects).map(({ id }) => id)).toEqual(['soon', 'later', 'undated', 'legacy', 'done'])
  expect(projects.filter((candidate) => matchesProject(candidate, 'none', ''))).toEqual([legacy])
})

test('a target date is past only after its day, and never for completed or archived projects', () => {
  const late = project('late', { targetDate: '2026-12-01', phase: 'active' })
  expect(isPastTarget(late, '2026-12-01')).toBe(false)
  expect(isPastTarget(late, '2026-12-02')).toBe(true)
  expect(isPastTarget({ ...late, phase: 'completed' }, '2026-12-02')).toBe(false)
  expect(isPastTarget({ ...late, archived: true }, '2026-12-02')).toBe(false)
  expect(isPastTarget(project('undated'), '2026-12-02')).toBe(false)
})
