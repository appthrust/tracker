// The home page's queues, each an ordinary `Filter` and `Sort` the server
// applies: the preview and its "See all" link read the same issues. A preview
// asks for one row more than it shows, which is how it knows there are more.
// Started and next list work items only: an epic or story stays "started" for
// as long as anything under it is, so it would never leave the queue.
import { issuePreviewQuery } from '../../api/queries'
import type { Filter, Sort } from '../../api/tracker'
import { WORK_ITEM_TYPES } from '../../model/issues'

export type HomeQueueId = 'decisions' | 'started' | 'next'
export type HomeQueue = { id: HomeQueueId; filter: Filter; sort: Sort }

export const HOME_PREVIEW_ROWS = 5

export const HOME_QUEUES: readonly HomeQueue[] = [
  { id: 'decisions', filter: { category: ['backlog', 'unstarted', 'started'], request: ['open'] }, sort: 'priority' },
  { id: 'started', filter: { category: ['started'], type: [...WORK_ITEM_TYPES] }, sort: 'updated' },
  { id: 'next', filter: { category: ['unstarted'], type: [...WORK_ITEM_TYPES] }, sort: 'priority' },
]

/** The preview of a queue in `scope` (a project id, `none`, or null for all projects). */
export function homeQueueQuery({ filter, sort }: HomeQueue, scope: string | null) {
  return issuePreviewQuery(scope ? { ...filter, project: [scope] } : filter, sort, HOME_PREVIEW_ROWS + 1)
}
