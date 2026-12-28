// The epics tree: epic › story › work items. Each level loads when its branch
// opens: an epic reads its story groups, a story (or "No story") reads its
// open work items a page at a time. Done and canceled groups and work sit
// behind a disclosure that starts closed and is not remembered; closed
// branches are not mounted, so nothing under them is fetched or refreshed.
// Every count is the server's, limited to the project scope.
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ArrowRight, ChevronDown, ChevronRight, CircleDashed, Plus } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import { issueGroupsQuery, type IssueGroupSummary } from '../../api/issue-groups'
import { issuesQuery } from '../../api/queries'
import type { Filter, IssueSummary, Sort, Status } from '../../api/tracker'
import { useText } from '../../i18n'
import { WORK_ITEM_TYPES } from '../../model/issues'
import { listHref, paths } from '../../routes/paths'
import { ActionError, Avatar, Button, cn, HrefLink, Loading, LoadFailed } from '../../ui'
import { OpenRequestMarker, RunLine } from '../agents/run-status'
import { EstimateBadge } from '../sprints/sprint-ui'
import { countOpen, splitGroups, storyBranch, workFilter } from './epic-explorer'
import { PriorityIcon, ProgressBar, StatusIcon, TypeIcon } from './visuals'

/** What every branch needs from the page. */
export type EpicTreeContext = {
  /** `?project=` as is, for links, and as a filter, for reads. */
  scope: string | null
  scopeFilter: Filter
  statusById: ReadonlyMap<string, Status>
  expanded: ReadonlySet<string>
  onToggle: (branch: string) => void
  /** New story in an epic, new work item in a story. */
  onCreate: (parent: IssueSummary) => void
}

const ROW_ACTION = 'inline-flex size-10 shrink-0 items-center justify-center rounded-md text-stone-500 transition-colors hover:bg-stone-200/60 hover:text-stone-900 md:size-7'
/** Left edges: a child's toggle sits under its parent's type mark. */
const STORY_INDENT = 'pl-4 md:pl-9'
const WORK_INDENT = 'pl-7 md:pl-18'

export function EpicTree({ groups, tree }: { groups: readonly IssueGroupSummary[]; tree: EpicTreeContext }) {
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-white">
      <SplitGroups groups={groups} tree={tree} indent="pl-3 md:pl-4">
        {(group) => (
          <Branch key={group.key} kind="epic" group={group} branch={group.key} listFilter={{ epic: [group.key] }} tree={tree}>
            <StoryBranches epic={group} tree={tree} />
          </Branch>
        )}
      </SplitGroups>
    </div>
  )
}

/** Mounted while its epic is open: the epic's stories and its work without a story. */
function StoryBranches({ epic, tree }: { epic: IssueGroupSummary; tree: EpicTreeContext }) {
  const { t } = useText()
  // The count covers stories and work items, so an empty epic needs no request.
  const query = useQuery({ ...issueGroupsQuery({ ...tree.scopeFilter, epic: [epic.key] }, 'story'), enabled: epic.count > 0 })
  if (epic.count === 0) return <Line indent={STORY_INDENT}>{t('tracker.epics.branchEmpty')}</Line>
  if (!query.data) return <Pending error={query.error} onRetry={() => void query.refetch()} indent={STORY_INDENT} />
  return (
    <>
      <SplitGroups groups={query.data} tree={tree} indent={STORY_INDENT}>
        {(story) => (
          <Branch
            key={story.key}
            kind="story"
            group={story}
            branch={storyBranch(epic.key, story.key)}
            within={epic.header?.identifier}
            // Stories themselves have no story: "No story" lists work items only.
            listFilter={{ epic: [epic.key], story: [story.key], type: [...WORK_ITEM_TYPES] }}
            tree={tree}
          >
            <Work epicKey={epic.key} story={story} tree={tree} />
          </Branch>
        )}
      </SplitGroups>
      {query.isError ? <ActionError error={query.error} className="m-3" /> : null}
    </>
  )
}

/** Mounted while its story is open: open work items, then the done and canceled ones on request. */
function Work({ epicKey, story, tree }: { epicKey: string; story: IssueGroupSummary; tree: EpicTreeContext }) {
  const { t } = useText()
  const open = countOpen(story, tree.statusById)
  const closed = story.count - open
  return (
    <>
      {open > 0 ? (
        <WorkItems filter={workFilter(tree.scopeFilter, epicKey, story.key, 'open')} sort="priority" tree={tree} />
      ) : (
        <Line indent={WORK_INDENT}>{closed > 0 ? t('tracker.epics.nothingOpen') : t('tracker.list.emptyTitle')}</Line>
      )}
      {closed > 0 ? (
        <ClosedDisclosure count={closed} indent={WORK_INDENT}>
          <WorkItems filter={workFilter(tree.scopeFilter, epicKey, story.key, 'closed')} sort="updated" tree={tree} />
        </ClosedDisclosure>
      ) : null}
    </>
  )
}

/** Open groups, then the done and canceled ones behind a disclosure. */
function SplitGroups({ groups, tree, indent, children }: { groups: readonly IssueGroupSummary[]; tree: EpicTreeContext; indent: string; children: (group: IssueGroupSummary) => ReactNode }) {
  const { t } = useText()
  const { open, closed } = splitGroups(groups, tree.statusById)
  return (
    <>
      {open.length > 0 ? <ul className="divide-y divide-stone-100">{open.map(children)}</ul> : <Line indent={indent}>{t('tracker.epics.nothingOpen')}</Line>}
      {closed.length > 0 ? (
        <ClosedDisclosure count={closed.length} indent={indent}>
          <ul className="divide-y divide-stone-100">{closed.map(children)}</ul>
        </ClosedDisclosure>
      ) : null}
    </>
  )
}

function ClosedDisclosure({ count, indent, children }: { count: number; indent: string; children: ReactNode }) {
  const { t } = useText()
  const [open, setOpen] = useState(false)
  const regionId = useId()
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <div className="border-t border-stone-100">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen(!open)}
        className={cn('flex min-h-10 w-full items-center gap-1.5 pr-3 text-left text-xs text-stone-500 -outline-offset-2 hover:bg-stone-50 hover:text-stone-900 md:min-h-8', indent)}
      >
        <Chevron aria-hidden className="size-3.5 shrink-0" />
        {t('tracker.epics.closed', { count })}
      </button>
      <div id={regionId} hidden={!open} className="border-t border-stone-100">
        {open ? children : null}
      </div>
    </div>
  )
}

/**
 * One epic or story (or "No epic" / "No story") with its toggle, status,
 * scoped progress and open count, "new" in it and a link to its issues. Two
 * lines until the wide layout. `children` mount only while it is open.
 */
function Branch({
  kind,
  group,
  branch,
  within,
  listFilter,
  tree,
  children,
}: {
  kind: 'epic' | 'story'
  group: IssueGroupSummary
  branch: string
  /** The epic's identifier, which tells the "No story" branches apart. */
  within?: string
  listFilter: Filter
  tree: EpicTreeContext
  children: ReactNode
}) {
  const { t } = useText()
  const regionId = useId()
  const { header } = group
  const expanded = tree.expanded.has(branch)
  const Chevron = expanded ? ChevronDown : ChevronRight
  const none = kind === 'epic' ? t('tracker.group.noEpic') : t('tracker.group.noStory')
  const name = header ? `${header.identifier} ${header.title}` : within ? `${none} (${within})` : none
  const status = header ? tree.statusById.get(header.statusId) : undefined
  const viewLabel = t('tracker.epics.viewIssuesOf', { name })
  const createLabel = kind === 'epic' ? t('tracker.epics.newStoryIn', { name }) : t('tracker.group.newIn', { name })
  return (
    <li>
      <div className={cn('flex flex-wrap items-center gap-x-2 pr-1 hover:bg-stone-50 md:py-1 md:pr-2 lg:flex-nowrap', kind === 'epic' ? 'pl-1 md:pl-2' : STORY_INDENT)}>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={regionId}
          aria-label={expanded ? t('tracker.group.collapse', { name }) : t('tracker.group.expand', { name })}
          onClick={() => tree.onToggle(branch)}
          className={ROW_ACTION}
        >
          <Chevron aria-hidden className="size-4" />
        </button>
        {header ? <TypeIcon type={kind} className={kind === 'epic' ? 'size-4' : undefined} /> : <CircleDashed aria-hidden className="size-3.5 shrink-0 text-stone-400" />}
        <div className="min-w-0 flex-1">
          {header ? (
            <HrefLink href={paths.issue(header.identifier)} title={name} className="flex min-w-0 items-baseline gap-2 hover:underline">
              <span className="shrink-0 font-mono text-xs text-stone-500">{header.identifier}</span>
              <span className={cn('line-clamp-2 min-w-0 break-words lg:line-clamp-1', kind === 'epic' ? 'text-sm font-semibold text-stone-900' : 'text-[13px] text-stone-800')}>{header.title}</span>
            </HrefLink>
          ) : (
            <span className="text-[13px] font-medium text-stone-600">{none}</span>
          )}
        </div>
        <div className="flex min-w-0 basis-full items-center gap-2 pl-3 text-xs text-stone-500 md:gap-3 md:pl-9 lg:shrink-0 lg:basis-auto lg:pl-0">
          {status ? (
            <span className="flex items-center gap-1 lg:w-24">
              <StatusIcon status={status} />
              <span className="max-w-24 truncate max-md:sr-only">{status.name}</span>
            </span>
          ) : null}
          <span className="lg:w-32">
            <ProgressBar progress={tree.scope ? group.progress : (header?.progress ?? group.progress)} />
          </span>
          <span className="whitespace-nowrap tabular-nums lg:w-20 lg:text-right">{t('tracker.epics.openCount', { count: countOpen(group, tree.statusById) })}</span>
          <span className="ml-auto flex shrink-0 items-center justify-end lg:w-14">
            {header ? (
              <button type="button" aria-label={createLabel} title={createLabel} onClick={() => tree.onCreate(header)} className={ROW_ACTION}>
                <Plus aria-hidden className="size-3.5" />
              </button>
            ) : null}
            <HrefLink
              href={listHref(paths.issues, { filter: listFilter, group: kind === 'epic' ? 'story' : undefined, project: tree.scope })}
              aria-label={viewLabel}
              title={viewLabel}
              className={ROW_ACTION}
            >
              <ArrowRight aria-hidden className="size-3.5" />
            </HrefLink>
          </span>
        </div>
      </div>
      <div id={regionId} hidden={!expanded} className="border-t border-stone-100">
        {expanded ? children : null}
      </div>
    </li>
  )
}

function WorkItems({ filter, sort, tree }: { filter: Filter; sort: Sort; tree: EpicTreeContext }) {
  const { t } = useText()
  const query = useInfiniteQuery(issuesQuery(filter, sort))
  if (!query.data) return <Pending error={query.error} onRetry={() => void query.refetch()} indent={WORK_INDENT} />
  const items = query.data.pages.flatMap((page) => page.items)
  return (
    <>
      {items.length > 0 ? (
        <ul className="divide-y divide-stone-100">
          {items.map((issue) => (
            <WorkItem key={issue.id} issue={issue} status={tree.statusById.get(issue.statusId)} />
          ))}
        </ul>
      ) : (
        <Line indent={WORK_INDENT}>{t('tracker.list.emptyTitle')}</Line>
      )}
      {query.isError ? <ActionError error={query.error} className="m-3" /> : null}
      {query.hasNextPage ? (
        <div className={cn('border-t border-stone-100 py-2 pr-3', WORK_INDENT)}>
          <Button size="sm" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
            {t('tracker.common.loadMore')}
          </Button>
        </div>
      ) : null}
    </>
  )
}

function WorkItem({ issue, status }: { issue: IssueSummary; status: Status | undefined }) {
  const { t } = useText()
  return (
    <li className={cn('flex min-h-10 items-center gap-2 py-1 pr-3 hover:bg-stone-50 md:min-h-8', WORK_INDENT)}>
      <span className="flex shrink-0 items-center" title={t(`tracker.priority.${issue.priority}`)}>
        <PriorityIcon priority={issue.priority} />
        <span className="sr-only">{t(`tracker.priority.${issue.priority}`)}</span>
      </span>
      <span className="flex shrink-0 items-center" title={status?.name}>
        <StatusIcon status={status} />
        <span className="sr-only">{status?.name}</span>
      </span>
      <HrefLink href={paths.issue(issue.identifier)} title={`${issue.identifier} ${issue.title}`} className="flex min-w-0 flex-1 items-baseline gap-2 text-[13px] text-stone-800 hover:text-stone-950 hover:underline">
        <span className="shrink-0 font-mono text-xs text-stone-500">{issue.identifier}</span>
        <span className="line-clamp-2 min-w-0 break-words md:line-clamp-1">{issue.title}</span>
      </HrefLink>
      {issue.activeRun ? <RunLine run={issue.activeRun} variant="row" /> : null}
      <OpenRequestMarker count={issue.openRequestCount} />
      {issue.estimate ? <EstimateBadge size={issue.estimate} /> : null}
      {issue.assignee ? <Avatar person={issue.assignee} size="xs" label={issue.assignee.name} /> : null}
    </li>
  )
}

/** A branch without data yet: loading, or why it failed with a retry. */
function Pending({ error, onRetry, indent }: { error: unknown; onRetry: () => void; indent: string }) {
  return error ? (
    <div className="p-3">
      <LoadFailed error={error} onRetry={onRetry} />
    </div>
  ) : (
    <div className={indent}>
      <Loading className="py-2.5 text-xs" />
    </div>
  )
}

function Line({ indent, children }: { indent: string; children: ReactNode }) {
  return <p className={cn('py-2.5 pr-3 text-xs text-stone-500', indent)}>{children}</p>
}
