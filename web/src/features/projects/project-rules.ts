// Pure project rules shared by the portfolio, the project page and the
// create/edit form: phases, the portfolio's order and filters, which saved
// views belong to a project, and what an edit actually changed.
import type { LabelColor, Progress, Project, ProjectPhase, UpdateProjectInput, View } from '../../api/tracker'

export const PROJECT_OUTCOME_MAX_BYTES = 1024
export const PROJECT_PHASES: readonly ProjectPhase[] = ['planned', 'active', 'completed']
/** `none`: nobody has set a phase; `all`: no phase filter. */
export type PhaseFilter = ProjectPhase | 'none' | 'all'
export const PHASE_FILTERS: readonly PhaseFilter[] = ['all', 'active', 'planned', 'completed', 'none']

/** A project as these pages read it; `progress` null = the server did not report it, which is not the same as no work. */
export type ProjectSummary = Omit<Project, 'progress'> & { progress: Progress | null }

/** The one place that accepts projects from a server without the delivery fields (an older release still running during a rollout). */
export function readProjects(projects: readonly (Omit<Project, 'outcome' | 'targetDate' | 'phase' | 'progress'> & Partial<Project>)[]): ProjectSummary[] {
  return projects.map((project) => ({ ...project, outcome: project.outcome ?? '', targetDate: project.targetDate ?? null, phase: project.phase ?? null, progress: project.progress ?? null }))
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

export function matchesProject(project: ProjectSummary, phase: PhaseFilter, query: string): boolean {
  if (phase !== 'all' && (project.phase ?? 'none') !== phase) return false
  const needle = query.trim().toLowerCase()
  return !needle || [project.name, project.outcome, project.description].some((text) => text.toLowerCase().includes(needle))
}

/** Views filtered to exactly this project; one that spans several projects belongs to none of them. */
export function projectViews(views: readonly View[], projectId: string): View[] {
  return views.filter((view) => view.filter.project?.length === 1 && view.filter.project[0] === projectId)
}

/** The target day is over (`today` in the workspace timezone) while the project is neither completed nor archived. */
export function isPastTarget(project: ProjectSummary, today: string): boolean {
  return project.targetDate !== null && project.targetDate < today && project.phase !== 'completed' && !project.archived
}

/** Form values; an empty `targetDate` or `phase` means "not set". */
export type ProjectDraft = { name: string; outcome: string; description: string; color: LabelColor; targetDate: string; phase: ProjectPhase | '' }

/** Only the fields the person changed from `original`, the project as the form opened with it. */
export function projectChanges(original: ProjectSummary, draft: ProjectDraft): UpdateProjectInput {
  const input: UpdateProjectInput = {}
  for (const key of ['name', 'outcome', 'description'] as const) {
    // Untouched text is never sent, even when it carries spaces the form would trim.
    if (draft[key] !== original[key] && draft[key].trim() !== original[key]) input[key] = draft[key].trim()
  }
  if (draft.color !== original.color) input.color = draft.color
  const targetDate = draft.targetDate || null
  if (targetDate !== original.targetDate) input.targetDate = targetDate
  const phase = draft.phase || null
  if (phase !== original.phase) input.phase = phase
  return input
}
