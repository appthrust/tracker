import type { IssueGroupSummary } from '../../api/issue-groups'
import type { Filter, GroupBy, IssueSummary, Sprint, Status, ViewLayout } from '../../api/tracker'
import { ISSUE_TYPES, levelOf, NO_GROUP } from '../../model/issues'
import { BACKLOG } from '../../model/sprints'

/** A status total across every lane, including lanes whose rows have never loaded. */
export function issueTotals(groups: IssueGroupSummary[]) {
  let count = 0
  const byStatus: Record<string, number> = {}
  for (const group of groups) {
    count += group.count
    for (const [id, n] of Object.entries(group.byStatus)) byStatus[id] = (byStatus[id] ?? 0) + n
  }
  return { count, byStatus }
}

/** `null` means an empty intersection, NOT a filter with empty arrays (which means all). */
export function groupFilter(filter: Filter, groupBy: Exclude<GroupBy, 'none'>, key: string, activeSprintId?: string): Filter | null {
  const selected = filter[groupBy]
  if (selected?.length && !selected.includes(key) && !(groupBy === 'sprint' && activeSprintId === key && selected.includes('active'))) return null
  if (groupBy === 'sprint') return { ...filter, sprint: [key] }
  const type = (filter.type?.length ? filter.type : ISSUE_TYPES).filter((kind) => levelOf(kind) < levelOf(groupBy))
  return type.length ? { ...filter, [groupBy]: [key], type } : null
}

function emptyGroup(key: string): IssueGroupSummary {
  return { key, header: null, count: 0, byStatus: {}, progress: { total: 0, completed: 0, points: { total: 0, completed: 0 } } }
}

export type SectionPlan = IssueGroupSummary & { sprint?: Sprint | null; collapsed: boolean; filter: Filter | null }

/** Sprints arrive in API order. Empty open sprints and the backlog are also drop targets. */
export function sectionPlans(
  groups: IssueGroupSummary[], groupBy: GroupBy, layout: ViewLayout, filter: Filter, sprints: Sprint[], toggled: Record<string, boolean>
): SectionPlan[] {
  // Status buckets include every matching issue, even those beyond the loaded pages.
  if (groupBy === 'none') return [{ ...emptyGroup('all'), ...issueTotals(groups), collapsed: false, filter }]
  let sections: (IssueGroupSummary & { sprint?: Sprint | null })[]
  if (groupBy === 'sprint') {
    const byKey = new Map(groups.map((group) => [group.key, group]))
    sections = sprints
      .filter((sprint) => sprint.state !== 'closed' || byKey.has(sprint.id))
      .map((sprint) => ({ ...(byKey.get(sprint.id) ?? emptyGroup(sprint.id)), sprint }))
    sections.push({ ...(byKey.get(BACKLOG) ?? emptyGroup(BACKLOG)), sprint: null })
  } else {
    sections = groups.filter((group) => group.key !== NO_GROUP).sort((a, b) => a.header!.number - b.header!.number)
    const none = groups.find((group) => group.key === NO_GROUP)
    if (none?.count || layout === 'board') sections.push(none ?? emptyGroup(NO_GROUP))
  }
  const active = groupBy === 'sprint' ? sprints.find((sprint) => sprint.state === 'active')?.id : undefined
  return sections.map((section, index) => {
    const collapsed = toggled[`${groupBy}:${section.key}`] ?? index >= 3
    const rows = !collapsed && section.count > 0 ? groupFilter(filter, groupBy, section.key, active) : null
    return { ...section, collapsed, filter: rows }
  })
}

export type StatusColumn = { status: Status; count: number; issues: IssueSummary[] }

/** Partition once, retaining the server's sort within each status and empty board columns. */
export function statusColumns(statuses: Status[], issues: IssueSummary[], byStatus: Record<string, number>): StatusColumn[] {
  const columns: StatusColumn[] = statuses.map((status) => ({ status, count: byStatus[status.id] ?? 0, issues: [] }))
  const byId = new Map(columns.map((column) => [column.status.id, column]))
  for (const issue of issues) byId.get(issue.statusId)?.issues.push(issue)
  return columns
}

/** Loading another page may insert rows before the old tail when the UI partitions by status. */
export function firstNewIssue(issues: IssueSummary[], visualOrder: IssueSummary[], previousLength: number) {
  if (visualOrder === issues) return issues[previousLength]
  const added = new Set(issues.slice(previousLength))
  return visualOrder.find((issue) => added.has(issue))
}
