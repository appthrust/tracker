// Pure project rules shared by the portfolio, the project page and the
// create/edit form: phases, health, the portfolio's order and filters, which
// saved views and teams belong to a project, and what an edit actually changed.
import type { LabelColor, Progress, Project, ProjectHealth, ProjectPhase, UpdateProjectInput, View } from '../../api/tracker'
import type { PortfolioSearch } from '../../routes/paths'

export const PROJECT_OUTCOME_MAX_BYTES = 1024
export const PROJECT_UPDATE_MAX_BYTES = 8192
export const PROJECT_TEAMS_MAX = 50
export const PROJECT_HEALTHS: readonly ProjectHealth[] = ['on_track', 'at_risk', 'off_track']
export const PROJECT_PHASES: readonly ProjectPhase[] = ['planned', 'active', 'completed']
/** `none`: nobody has set a phase; `all`: no phase filter. */
export type PhaseFilter = ProjectPhase | 'none' | 'all'
export const PHASE_FILTERS: readonly PhaseFilter[] = ['all', 'active', 'planned', 'completed', 'none']
/** `none`: no report yet; `all`: no health filter. */
export type HealthFilter = ProjectHealth | 'none' | 'all'
export const HEALTH_FILTERS: readonly HealthFilter[] = ['all', ...PROJECT_HEALTHS, 'none']
/** `team` is a team id, `none` for projects without teams, or `all`. */
export type ProjectFilter = { phase: PhaseFilter; team: string; health: HealthFilter; query: string }
export const NO_PROJECT_FILTER: ProjectFilter = { phase: 'all', team: 'all', health: 'all', query: '' }

/** The filters a portfolio URL carries; a missing or unknown phase or health does not narrow. */
export function portfolioFilter({ phase, team, health, q }: PortfolioSearch): ProjectFilter {
  return {
    phase: PHASE_FILTERS.find((value) => value === phase) ?? 'all',
    team: team ?? 'all',
    health: HEALTH_FILTERS.find((value) => value === health) ?? 'all',
    query: q ?? '',
  }
}

/** `search` with some keys changed. Defaults (an `all` choice, empty) are left out, so an unfiltered portfolio has a bare URL. */
export function changePortfolioSearch(search: PortfolioSearch, patch: PortfolioSearch): PortfolioSearch {
  const next = { ...search, ...patch }
  for (const key of ['phase', 'team', 'health'] as const) if (next[key] === 'all') delete next[key]
  for (const key of Object.keys(next) as (keyof PortfolioSearch)[]) if (!next[key]) delete next[key]
  return next
}

/** A project as these pages read it; `progress` null = the server did not report it, which is not the same as no work. */
export type ProjectSummary = Omit<Project, 'progress'> & { progress: Progress | null }

type DeliveryField = 'outcome' | 'startDate' | 'targetDate' | 'documentCount' | 'phase' | 'progress' | 'lead' | 'teamIds' | 'health' | 'lastUpdateAt'

/** The one place that accepts projects from a server without the delivery fields (an older release still running during a rollout). */
export function readProjects(projects: readonly (Omit<Project, DeliveryField> & Partial<Project>)[]): ProjectSummary[] {
  return projects.map((project) => ({
    ...project,
    outcome: project.outcome ?? '',
    startDate: project.startDate ?? null,
    targetDate: project.targetDate ?? null,
    documentCount: project.documentCount ?? 0,
    phase: project.phase ?? null,
    progress: project.progress ?? null,
    lead: project.lead ?? null,
    teamIds: project.teamIds ?? [],
    health: project.health ?? null,
    lastUpdateAt: project.lastUpdateAt ?? null,
  }))
}

const PHASE_ORDER: readonly PhaseFilter[] = ['active', 'planned', 'none', 'completed']
const phaseRank = (project: ProjectSummary) => PHASE_ORDER.indexOf(project.phase ?? 'none')
/** Sorts after every calendar date. */
const NO_DATE = '~'

/** Under way first, completed last; within a phase the nearest target date, then the name. */
export function orderProjects(projects: readonly ProjectSummary[]): ProjectSummary[] {
  const target = (project: ProjectSummary) => project.targetDate ?? NO_DATE
  return [...projects].sort((a, b) => phaseRank(a) - phaseRank(b) || (target(a) < target(b) ? -1 : target(a) > target(b) ? 1 : 0) || a.name.localeCompare(b.name))
}

export function matchesProject(project: ProjectSummary, { phase, team, health, query }: ProjectFilter): boolean {
  if (phase !== 'all' && (project.phase ?? 'none') !== phase) return false
  if (health !== 'all' && (project.health ?? 'none') !== health) return false
  if (team !== 'all' && !(team === 'none' ? project.teamIds.length === 0 : project.teamIds.includes(team))) return false
  const needle = query.trim().toLowerCase()
  return !needle || [project.name, project.outcome, project.description, project.lead?.name ?? ''].some((text) => text.toLowerCase().includes(needle))
}

/** The projects a team takes part in, in portfolio order with archived ones last. */
export function teamProjects(projects: readonly ProjectSummary[], teamId: string): ProjectSummary[] {
  return orderProjects(projects.filter((project) => project.teamIds.includes(teamId))).sort((a, b) => Number(a.archived) - Number(b.archived))
}

/** The project names a newer report than the newest one loaded (`head`, null when none is). */
export function isHistoryBehind(head: string | null, lastUpdateAt: string | null): boolean {
  return lastUpdateAt !== null && (head === null || Date.parse(lastUpdateAt) > Date.parse(head))
}

/** Views filtered to exactly this project; one that spans several projects belongs to none of them. */
export function projectViews(views: readonly View[], projectId: string): View[] {
  return views.filter((view) => view.filter.project?.length === 1 && view.filter.project[0] === projectId)
}

/** The target day is over (`today` in the workspace timezone) while the project is neither completed nor archived. */
export function isPastTarget(project: ProjectSummary, today: string): boolean {
  return project.targetDate !== null && project.targetDate < today && project.phase !== 'completed' && !project.archived
}

/** Form values (YYYY-MM-DD, or empty): both dates are set and the wrong way round. The same day is fine. */
export function startsAfterTarget(startDate: string, targetDate: string): boolean {
  return startDate !== '' && targetDate !== '' && startDate > targetDate
}

/** Form values; an empty date or `phase` means "not set". */
export type ProjectDraft = { name: string; outcome: string; description: string; color: LabelColor; startDate: string; targetDate: string; phase: ProjectPhase | ''; leadSub: string | null; teamIds: readonly string[] }

/** Only the fields the person changed from `original`, the project as the form opened with it. */
export function projectChanges(original: ProjectSummary, draft: ProjectDraft): UpdateProjectInput {
  const input: UpdateProjectInput = {}
  for (const key of ['name', 'outcome', 'description'] as const) {
    // Untouched text is never sent, even when it carries spaces the form would trim.
    if (draft[key] !== original[key] && draft[key].trim() !== original[key]) input[key] = draft[key].trim()
  }
  if (draft.color !== original.color) input.color = draft.color
  for (const key of ['startDate', 'targetDate'] as const) {
    const date = draft[key] || null
    if (date !== original[key]) input[key] = date
  }
  const phase = draft.phase || null
  if (phase !== original.phase) input.phase = phase
  if (draft.leadSub !== (original.lead?.sub ?? null)) input.leadSub = draft.leadSub
  // A set: picking a team again after removing it is no change.
  if (draft.teamIds.length !== original.teamIds.length || draft.teamIds.some((teamId) => !original.teamIds.includes(teamId))) input.teamIds = [...draft.teamIds]
  return input
}
