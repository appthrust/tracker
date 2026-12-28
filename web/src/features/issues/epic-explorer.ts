// Pure rules of the epics tree (`/epics`, epic-tree.tsx): which groups count as
// closed, the filter behind each branch, and the remembered expansion. A
// branch key is `<epic>` or `<epic>/<story>`, where each part is an issue id
// or `none`, so "no story" is remembered per epic.
import type { IssueGroupSummary } from '../../api/issue-groups'
import type { Filter, Status, StatusCategory } from '../../api/tracker'
import { WORK_ITEM_TYPES } from '../../model/issues'

type StatusById = ReadonlyMap<string, Pick<Status, 'category'>>

/** The two halves of a branch's work: open is shown first, closed only on request. */
export type WorkState = 'open' | 'closed'
const WORK_CATEGORIES: Record<WorkState, StatusCategory[]> = { open: ['backlog', 'unstarted', 'started'], closed: ['completed', 'canceled'] }

/** A status this page has not loaded yet counts as open: unknown work must not be hidden. */
const isClosedStatus = (statusId: string, statusById: StatusById) => {
  const category = statusById.get(statusId)?.category
  return category === 'completed' || category === 'canceled'
}

/** Rows of the group that are neither done nor canceled. */
export function countOpen(group: Pick<IssueGroupSummary, 'byStatus'>, statusById: StatusById): number {
  return Object.entries(group.byStatus).reduce((sum, [statusId, count]) => (isClosedStatus(statusId, statusById) ? sum : sum + count), 0)
}

/**
 * Groups by number with "none" last, split into open and closed. A group is
 * closed only when its epic or story is done or canceled and nothing under it
 * is open, so active work below a finished epic stays in sight.
 */
export function splitGroups(groups: readonly IssueGroupSummary[], statusById: StatusById): Record<WorkState, IssueGroupSummary[]> {
  const out: Record<WorkState, IssueGroupSummary[]> = { open: [], closed: [] }
  const order = (group: IssueGroupSummary) => group.header?.number ?? Infinity
  for (const group of [...groups].sort((a, b) => (order(a) === order(b) ? 0 : order(a) - order(b)))) {
    const closed = (!group.header || isClosedStatus(group.header.statusId, statusById)) && countOpen(group, statusById) === 0
    out[closed ? 'closed' : 'open'].push(group)
  }
  return out
}

/** The work items (never epics or stories) of one story branch, or of an epic's "no story" branch. */
export function workFilter(scope: Filter, epicKey: string, storyKey: string, state: WorkState): Filter {
  return { ...scope, epic: [epicKey], story: [storyKey], type: [...WORK_ITEM_TYPES], category: WORK_CATEGORIES[state] }
}

// --- remembered expansion ------------------------------------------------------

export const storyBranch = (epicKey: string, storyKey: string) => `${epicKey}/${storyKey}`

/** Expansion belongs to one person in one workspace. */
export const expandedStorageKey = (workspaceId: string, sub: string) => `tracker.epicTree.${workspaceId}.${sub}`

/** Opens or closes one branch. Closing an epic keeps its stories' expansion for when it opens again. */
export function toggleBranch(expanded: ReadonlySet<string>, branch: string): ReadonlySet<string> {
  const next = new Set(expanded)
  if (!next.delete(branch)) next.add(branch)
  return next
}

/** Stored branches; anything missing or malformed starts collapsed. */
export function parseExpanded(raw: string | null): ReadonlySet<string> {
  if (!raw) return new Set()
  try {
    const parsed: unknown = JSON.parse(raw)
    return new Set(Array.isArray(parsed) ? parsed.filter((branch): branch is string => typeof branch === 'string' && branch !== '') : [])
  } catch {
    return new Set()
  }
}

export const serializeExpanded = (expanded: ReadonlySet<string>) => JSON.stringify([...expanded])
