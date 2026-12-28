import { expect, test } from 'bun:test'
import type { Filter, Project, View } from '../../api/tracker'
import {
  changePortfolioSearch,
  isHistoryBehind,
  isPastTarget,
  matchesProject,
  NO_PROJECT_FILTER,
  orderProjects,
  portfolioFilter,
  projectChanges,
  projectViews,
  readProjects,
  startsAfterTarget,
  teamProjects,
  type ProjectDraft,
  type ProjectFilter,
  type ProjectSummary,
} from './project-rules'

const project = (id: string, extra: Partial<Project> = {}): Project => ({
  id,
  name: id,
  description: '',
  outcome: '',
  startDate: null,
  targetDate: null,
  documentCount: 0,
  phase: null,
  lead: null,
  teamIds: [],
  health: null,
  lastUpdateAt: null,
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
  startDate: source.startDate ?? '',
  targetDate: source.targetDate ?? '',
  phase: source.phase ?? '',
  leadSub: source.lead?.sub ?? null,
  teamIds: source.teamIds,
  ...extra,
})
const matching = (projects: ProjectSummary[], filter: Partial<ProjectFilter>) => projects.filter((candidate) => matchesProject(candidate, { ...NO_PROJECT_FILTER, ...filter })).map(({ id }) => id)

test('an edit sends only what changed, and clears a date or phase with null', () => {
  const original = project('p', { outcome: 'Faster setup', description: '  kept as written\n', targetDate: '2026-12-01', phase: 'active' })
  expect(projectChanges(original, draftOf(original))).toEqual({})
  expect(projectChanges(original, draftOf(original, { outcome: '', targetDate: '', phase: '' }))).toEqual({ outcome: '', targetDate: null, phase: null })
  expect(projectChanges(original, draftOf(original, { name: ' Renamed ', outcome: 'Faster setup ' }))).toEqual({ name: 'Renamed' })
})

test('each date is sent on its own: omitted while untouched, null when cleared', () => {
  const original = project('p', { startDate: '2028-02-29', targetDate: '2028-03-31' })
  expect(projectChanges(original, draftOf(original))).toEqual({})
  expect(projectChanges(original, draftOf(original, { startDate: '' }))).toEqual({ startDate: null })
  expect(projectChanges(original, draftOf(original, { targetDate: '' }))).toEqual({ targetDate: null })
  expect(projectChanges(project('q'), draftOf(project('q'), { startDate: '2028-02-29' }))).toEqual({ startDate: '2028-02-29' })
})

test('a start after the target is refused only when both are set', () => {
  expect(startsAfterTarget('2028-03-01', '2028-02-29')).toBe(true)
  expect(startsAfterTarget('0999-12-31', '1000-01-01')).toBe(false)
  expect(startsAfterTarget('2028-02-29', '2028-02-29')).toBe(false)
  expect(startsAfterTarget('2028-03-01', '')).toBe(false)
  expect(startsAfterTarget('', '2028-02-29')).toBe(false)
})

test('an edit sends the lead and teams only when they changed, and clears them explicitly', () => {
  const original = project('p', { lead: { sub: 'ada', name: 'Ada' }, teamIds: ['archived', 'web'] })
  expect(projectChanges(original, draftOf(original, { teamIds: ['web', 'archived'] }))).toEqual({})
  expect(projectChanges(original, draftOf(original, { teamIds: ['archived', 'web', 'ops'] }))).toEqual({ teamIds: ['archived', 'web', 'ops'] })
  expect(projectChanges(original, draftOf(original, { teamIds: ['web', 'ops'] }))).toEqual({ teamIds: ['web', 'ops'] })
  expect(projectChanges(original, draftOf(original, { leadSub: null, teamIds: [] }))).toEqual({ leadSub: null, teamIds: [] })
  expect(projectChanges(project('q'), draftOf(project('q'), { leadSub: 'ada' }))).toEqual({ leadSub: 'ada' })
})

test('team and health filters combine, and "none" means unset only', () => {
  const projects = [
    project('both', { teamIds: ['ops', 'web'], health: 'at_risk', phase: 'active' }),
    project('web', { teamIds: ['web'], health: 'on_track', lead: { sub: 'ada', name: 'Ada Lovelace' } }),
    project('unset'),
  ]
  expect(matching(projects, {})).toEqual(['both', 'web', 'unset'])
  expect(matching(projects, { team: 'web' })).toEqual(['both', 'web'])
  expect(matching(projects, { team: 'web', health: 'at_risk', phase: 'active' })).toEqual(['both'])
  expect(matching(projects, { team: 'ops', health: 'on_track' })).toEqual([])
  expect(matching(projects, { team: 'none' })).toEqual(['unset'])
  expect(matching(projects, { health: 'none' })).toEqual(['unset'])
  expect(matching(projects, { query: 'lovelace' })).toEqual(['web'])
})

test('the URL carries the filters both ways and leaves defaults out', () => {
  const search = changePortfolioSearch({ scale: 'week' }, { phase: 'active', team: 'none', health: 'at_risk', q: '公開 & 1' })
  expect(search).toEqual({ scale: 'week', phase: 'active', team: 'none', health: 'at_risk', q: '公開 & 1' })
  expect(portfolioFilter(search)).toEqual({ phase: 'active', team: 'none', health: 'at_risk', query: '公開 & 1' })
  expect(changePortfolioSearch(search, { phase: 'all', team: 'all', health: 'all', q: '' })).toEqual({ scale: 'week' })
  // "all" is a choice in the lists but an ordinary word in the search.
  expect(changePortfolioSearch({}, { q: 'all' })).toEqual({ q: 'all' })
  expect(portfolioFilter({})).toEqual(NO_PROJECT_FILTER)
  expect(portfolioFilter({ phase: 'paused', health: 'fine' })).toEqual(NO_PROJECT_FILTER)
})

test('a team lists only the projects that name it, archived ones last', () => {
  const projects = [project('old', { teamIds: ['web'], archived: true, phase: 'active' }), project('other', { teamIds: ['ops'] }), project('done', { teamIds: ['web'], phase: 'completed' }), project('now', { teamIds: ['ops', 'web'], phase: 'active' })]
  expect(teamProjects(projects, 'web').map(({ id }) => id)).toEqual(['now', 'done', 'old'])
})

test('the loaded history is behind only when the project names a later report', () => {
  expect(isHistoryBehind(null, null)).toBe(false)
  expect(isHistoryBehind(null, '2026-12-02T00:00:00Z')).toBe(true)
  expect(isHistoryBehind('2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z')).toBe(true)
  expect(isHistoryBehind('2026-12-02T00:00:00.000Z', '2026-12-02T00:00:00Z')).toBe(false)
  // Just posted: the history refreshed before the project list did.
  expect(isHistoryBehind('2026-12-03T00:00:00Z', '2026-12-02T00:00:00Z')).toBe(false)
})

test('a project from a server without the delivery fields reads as unset, with progress unknown rather than zero', () => {
  const { outcome: _outcome, startDate: _startDate, targetDate: _targetDate, documentCount: _documentCount, phase: _phase, progress: _progress, lead: _lead, teamIds: _teamIds, health: _health, lastUpdateAt: _lastUpdateAt, ...older } = project('older')
  const [read] = readProjects([older])
  expect(read).toMatchObject({ outcome: '', startDate: null, targetDate: null, documentCount: 0, phase: null, progress: null, lead: null, teamIds: [], health: null, lastUpdateAt: null })
  expect(matching([read!], { phase: 'none', team: 'none', health: 'none', query: 'older' })).toEqual(['older'])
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
  expect(matching(projects, { phase: 'none' })).toEqual(['legacy'])
})

test('a target date is past only after its day, and never for completed or archived projects', () => {
  const late = project('late', { targetDate: '2026-12-01', phase: 'active' })
  expect(isPastTarget(late, '2026-12-01')).toBe(false)
  expect(isPastTarget(late, '2026-12-02')).toBe(true)
  expect(isPastTarget({ ...late, phase: 'completed' }, '2026-12-02')).toBe(false)
  expect(isPastTarget({ ...late, archived: true }, '2026-12-02')).toBe(false)
  expect(isPastTarget(project('undated'), '2026-12-02')).toBe(false)
})
