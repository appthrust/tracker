// One column per status. Cards drag between columns (native drag and drop) to
// change status; the status chip and the command palette do the same from the
// keyboard. Cards show their project while the board spans projects, their
// sprint while it spans sprints, and their size. With a grouping the board
// has one swimlane per epic, story or sprint (same columns, the lane
// collapsible): dropping a card in another epic/story lane makes that lane's
// issue its parent (the "No epic/story" lane takes it out only when that
// grouping issue is its direct parent); in another sprint lane it moves the
// card to that sprint (or the backlog). Drops the rules forbid are refused
// with a toast. A member story's card lists the work under it. A card with a
// live or stalled agent run shows the agent, its state and latest report; a
// card with open requests shows how many.
import { Plus } from 'lucide-react'
import { useState, type DragEvent, type ReactNode } from 'react'
import type { IssueSummary, Status, UpdateIssueInput } from '../../api/tracker'
import { useText } from '../../i18n'
import { levelOf, NO_GROUP } from '../../model/issues'
import { isSprintSection } from '../../model/sprints'
import { paths } from '../../routes/paths'
import { cn, HrefLink, showToast } from '../../ui'
import { OpenRequestMarker, RunLine } from '../agents/run-status'
import { useSprintMove } from '../sprints/sprint-sections'
import { setUi, uiStore, useUi } from '../ui-state'
import { hierarchyProblem } from './hierarchy'
import { DRAG_TYPE, isPlainClick, NestedWork, SectionHeading, WorkToggle, type GroupedProps, type RowOptions } from './issue-list'
import { PageControls, type PagedColumn, type PagedSection } from './issue-pages'
import { issueTotals } from './issue-sections'
import { IssueSlot } from './issue-window'
import { AssigneePicker, EstimatePicker, IssueProjectPicker, LabelPill, PriorityPicker, SprintPicker, useIssueEditor } from './properties'
import { TeamLink } from '../teams/team-picker'
import { useReference } from './use-reference'
import { ProgressBar, StatusIcon, TypeIcon } from './visuals'

type BoardProps = { lanes: PagedSection[]; onOpen: (issue: { identifier: string }) => void; onNewIssue: (statusId: string) => void; rows: RowOptions }

export function IssueBoard(props: BoardProps & { grouped?: GroupedProps; statuses: Status[] }) {
  const { t } = useText()
  const { statuses } = props
  const { update } = useIssueEditor()
  const moveToSprint = useSprintMove()
  const [over, setOver] = useState<string | null>(null)
  const { lanes, onOpen, onNewIssue, rows, grouped } = props
  const drop = (event: DragEvent, laneKey: string, statusId: string) => {
    event.preventDefault()
    setOver(null)
    const issueId = event.dataTransfer.getData(DRAG_TYPE)
    const issue = uiStore.state.context.find((candidate) => candidate.id === issueId)
    const lane = lanes.find((candidate) => candidate.key === laneKey)
    if (!issue || !lane) return
    if (grouped?.groupBy === 'sprint' && isSprintSection(lane)) return moveToSprint(issue, lane, issue.statusId !== statusId ? { statusId } : {})
    const input: UpdateIssueInput = {}
    let parent: IssueSummary | null | undefined
    if (issue.statusId !== statusId) input.statusId = statusId
    const hierarchy = grouped && grouped.groupBy !== 'sprint' ? grouped.groupBy : undefined
    const from = hierarchy ? (issue[hierarchy]?.id ?? NO_GROUP) : laneKey
    if (hierarchy && from !== laneKey) {
      const refuse = (detail: string) => showToast({ tone: 'error', title: t('tracker.hierarchy.moveRefused', { identifier: issue.identifier }), detail })
      const header = lane.header
      if (!header) {
        // Out of the group only when the grouping issue is the direct parent; a deeper parent stays and keeps it there.
        if (issue.parent?.id !== from) return refuse(t('tracker.hierarchy.otherParent', { identifier: issue.parent?.identifier ?? '' }))
        input.parentId = null
        parent = null
      } else {
        const problem = hierarchyProblem(t, issue, { id: header.id, type: hierarchy })
        if (problem) return refuse(problem)
        input.parentId = header.id
        parent = header
      }
    }
    if (Object.keys(input).length > 0) update({ id: issue.id, input, parent })
  }
  const column = (laneKey: string, { status, count, issues, page, reader }: PagedColumn, head: ReactNode, fill: boolean) => {
    const target = `${laneKey}:${status.id}`
    return (
      <section
        key={status.id}
        aria-label={head ? undefined : status.name}
        aria-labelledby={head ? `column-${status.id}` : undefined}
        data-status-column={status.id}
        data-lane={laneKey}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'move'
          setOver(target)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver((current) => (current === target ? null : current))
        }}
        onDrop={(event) => drop(event, laneKey, status.id)}
        className={cn('flex w-[min(81vw,18rem)] shrink-0 snap-start flex-col rounded-lg transition-colors md:w-64', over === target && 'bg-accent-soft ring-1 ring-accent-line')}
      >
        {head}
        <div className={cn('min-h-16 [scrollbar-width:thin]', fill ? 'flex-1 overflow-y-auto' : 'pt-2')}>
          {reader}
          <ul className="flex flex-col gap-2.5 px-0.5 pt-0.5 pb-2">
            {issues.map((issue, index) => (
              <IssueSlot key={issue.id} issue={issue} card index={index} count={count}>
                <BoardCard issue={issue} onOpen={onOpen} rows={rows} />
              </IssueSlot>
            ))}
          </ul>
          <PageControls page={page} count={count} />
        </div>
      </section>
    )
  }
  const columnHead = (status: Status, count: number) => (
    <h2 id={`column-${status.id}`} className="flex h-11 shrink-0 items-center gap-2 px-1 text-[13px] font-semibold text-stone-700">
      <StatusIcon status={status} />
      <span className="truncate">{status.name}</span>
      <span className="text-stone-400 tabular-nums">{count}</span>
      <button
        type="button"
        aria-label={t('tracker.list.newInStatus', { status: status.name })}
        title={t('tracker.list.newInStatus', { status: status.name })}
        onClick={() => onNewIssue(status.id)}
        className="ml-auto flex size-6 items-center justify-center rounded text-stone-400 hover:bg-stone-200 hover:text-stone-700"
      >
        <Plus aria-hidden className="size-3.5" />
      </button>
    </h2>
  )

  if (!grouped) {
    const lane = lanes[0]!
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex min-h-0 flex-1 scroll-px-4 gap-3 overflow-x-auto bg-canvas/60 px-4 pt-3 pb-3 max-md:snap-x sm:px-5">
          {lane.columns.map((group) => column(lane.key, group, columnHead(group.status, group.count), true))}
        </div>
      </div>
    )
  }
  // Swimlanes: one sticky row of status headings (totals across lanes), then each lane's heading and its cells.
  const { byStatus } = issueTotals(lanes)
  return (
    <div className="h-full min-h-0 overflow-auto bg-canvas/60 pb-6">
      <div className="w-max min-w-full">
        <div className="sticky top-0 z-[2] flex gap-3 border-b border-line bg-white px-4 py-1 sm:px-6">
          {statuses.map((status) => (
            <div key={status.id} className="w-[min(81vw,18rem)] shrink-0 md:w-64">
              {columnHead(status, byStatus[status.id] ?? 0)}
            </div>
          ))}
        </div>
        {lanes.map((lane) => (
          <section key={lane.key} aria-label={lane.header ? `${lane.header.identifier} ${lane.header.title}` : lane.sprint?.name} className="border-b border-line">
            <SectionHeading section={lane} grouped={grouped} onOpen={onOpen} variant="lane" />
            <div id={`group-rows-${lane.key}`} hidden={lane.collapsed}>
              {lane.collapsed ? null : (
                <div className="flex gap-3 px-4 pb-3 sm:px-6">
                  {lane.columns.map((group) => column(lane.key, group, null, false))}
                </div>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

function BoardCard({ issue, onOpen, rows }: { issue: IssueSummary; onOpen: (issue: { identifier: string }) => void; rows: RowOptions }) {
  const { t } = useText()
  const { labelById } = useReference()
  const focused = useUi((state) => state.focusedId === issue.id)
  const selected = useUi((state) => state.selectedIds.includes(issue.id))
  const [expanded, setExpanded] = useState(false)
  return (
      <div
        data-issue-row={issue.id}
        role="group"
        aria-label={`${issue.identifier} ${issue.title}`}
        tabIndex={focused ? 0 : -1}
        draggable
        onDragStart={(event) => {
          event.dataTransfer.setData(DRAG_TYPE, issue.id)
          event.dataTransfer.setData('text/plain', issue.identifier)
          event.dataTransfer.effectAllowed = 'move'
        }}
        onFocus={(event) => {
          if (event.target === event.currentTarget) setUi({ focusedId: issue.id })
        }}
        onClick={(event) => {
          setUi({ focusedId: issue.id })
          if ((event.target as HTMLElement).closest('button, a, input, [role="dialog"]')) return
          onOpen(issue)
        }}
        className={cn(
          'scroll-mt-14 cursor-grab rounded-[9px] border border-line bg-white px-3 py-3 shadow-xs hover:border-stone-300 hover:shadow-sm focus:outline-none active:cursor-grabbing',
          focused && 'border-accent-line ring-1 ring-accent',
          selected && 'bg-accent-soft'
        )}
      >
        <div className="flex items-center gap-1.5 text-xs text-stone-500">
          {rows.sprintScreen && issue.type === 'story' ? <WorkToggle story={issue} expanded={expanded} onToggle={() => setExpanded(!expanded)} /> : null}
          <PriorityPicker issue={issue} />
          <span className="text-[11.5px] tracking-wide tabular-nums">{issue.identifier}</span>
          <TypeIcon type={issue.type} />
          <OpenRequestMarker count={issue.openRequestCount} />
          <span className="ml-auto">
            <AssigneePicker issue={issue} />
          </span>
        </div>
        <HrefLink
          href={paths.issue(issue.identifier)}
          draggable={false}
          className="mt-1.5 line-clamp-2 block text-[13.5px] leading-relaxed font-medium text-stone-800 hover:text-stone-950"
          onClick={(event) => {
            if (!isPlainClick(event)) return
            event.preventDefault()
            setUi({ focusedId: issue.id })
            onOpen(issue)
          }}
        >
          {issue.title}
        </HrefLink>
        {levelOf(issue.type) > 0 && issue.progress ? <ProgressBar progress={issue.progress} className="mt-1.5" /> : null}
        {issue.activeRun ? <RunLine run={issue.activeRun} variant="card" /> : null}
        <div className="mt-2 flex flex-wrap items-center gap-1 empty:hidden">
          {issue.teamId && rows.team?.length !== 1 ? <TeamLink id={issue.teamId} /> : null}
          {issue.milestoneId && rows.milestoneNames?.has(issue.milestoneId) ? (
            <span className="max-w-32 truncate text-xs text-stone-600" title={t('tracker.milestone.label')}>{rows.milestoneNames.get(issue.milestoneId)}</span>
          ) : null}
          {issue.labelIds.map((id) => {
            const label = labelById.get(id)
            return label ? <LabelPill key={id} name={label.name} color={label.color} /> : null
          })}
          {issue.report ? <span className="truncate text-[11px] text-stone-400">{issue.report.environment}</span> : null}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1 empty:hidden">
          {rows.showProject && issue.projectId ? <IssueProjectPicker issue={issue} /> : null}
          <span className="ml-auto flex items-center gap-1">
            <EstimatePicker issue={issue} />
            {rows.showSprint ? <SprintPicker issue={issue} /> : null}
          </span>
        </div>
        {expanded && rows.sprintScreen && issue.type === 'story' ? <NestedWork story={issue} rows={rows} onOpen={onOpen} compact /> : null}
      </div>
  )
}
