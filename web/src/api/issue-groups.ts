import { queryOptions } from '@tanstack/react-query'
import { compactFilter } from '../model/issues'
import { collectionRefresh, primeIssueCursor } from './issue-refresh'
import { trackerApi, type Filter, type GroupBy, type IssueSummary, type Progress } from './tracker'

export type GroupDimension = Exclude<GroupBy, 'none'> | 'status'
export type IssueGroupSummary = {
  key: string
  header: IssueSummary | null
  count: number
  byStatus: Record<string, number>
  progress: Progress
}

export function issueGroupsQuery(filter: Filter, groupBy: GroupDimension) {
  const compact = compactFilter(filter)
  return queryOptions({
    ...collectionRefresh,
    queryKey: ['tracker', 'issue-groups', groupBy, compact] as const,
    queryFn: async ({ client }) => {
      await primeIssueCursor(client)
      return trackerApi.issues.groups(groupBy, compact)
    },
  })
}
