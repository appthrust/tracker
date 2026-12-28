// Pure milestone rules shared by the project's section, the issue pickers, the
// list filter and the issue history.
import type { Filter, Milestone, TimelineItem, UpdateMilestoneInput } from '../../api/tracker'

export const MILESTONE_NAME_MAX = 100
export const MILESTONE_DESCRIPTION_MAX_BYTES = 4096
/** Picker and Filter value for "no milestone"; never a milestone id. */
export const NO_MILESTONE = 'none'

/** A YYYY-MM-DD calendar day with its year (no timezone shift). */
export function formatCalendarDay(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`))
}

/** The target day is over (`today` in the workspace timezone) and its work is not all done. */
export function isPastMilestone({ targetDate, progress }: Pick<Milestone, 'targetDate' | 'progress'>, today: string): boolean {
  return targetDate !== null && targetDate < today && (progress.total === 0 || progress.completed < progress.total)
}

/** Form values; an empty `targetDate` means "not set". */
export type MilestoneDraft = { name: string; description: string; targetDate: string }

/** Only the fields the person changed from `original`, the milestone as the form opened with it. */
export function milestoneChanges(original: Milestone, draft: MilestoneDraft): UpdateMilestoneInput {
  const input: UpdateMilestoneInput = {}
  for (const key of ['name', 'description'] as const) {
    if (draft[key] !== original[key] && draft[key].trim() !== original[key]) input[key] = draft[key].trim()
  }
  const targetDate = draft.targetDate || null
  if (targetDate !== original.targetDate) input.targetDate = targetDate
  return input
}

/**
 * `filter` moved to other projects by hand. Milestones belong to one project,
 * so the chosen ones go (they would match nothing); "no milestone" holds in any.
 */
export function withProjects(filter: Filter, project: string[] | undefined): Filter {
  if ((filter.project ?? []).join() === (project ?? []).join()) return filter
  return { ...filter, project, milestone: filter.milestone?.filter((value) => value === NO_MILESTONE) }
}

/**
 * The projects whose milestones an issue's history can name: its current one
 * and every one it moved between. None while no milestone ever changed.
 */
export function milestoneProjects(items: readonly TimelineItem[], projectId: string | null): string[] {
  const activities = items.flatMap((item) => (item.kind === 'activity' ? [item.activity] : []))
  if (!activities.some((activity) => activity.field === 'milestone')) return []
  const ids = new Set(projectId ? [projectId] : [])
  for (const { field, from, to } of activities) {
    if (field === 'project') for (const value of [from, to]) if (typeof value === 'string') ids.add(value)
  }
  return [...ids]
}
