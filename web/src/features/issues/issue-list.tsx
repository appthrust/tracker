// Dense list grouped by status (category order), or — with a grouping — by
// epic, story or sprint in collapsible sections ("No epic/story" and the
// backlog last). Each row: checkbox (X), priority, identifier, status, title
// (epics and stories add their mark and progress), project (when the list
// spans projects), sprint (when it spans sprints), labels, counts, estimate,
// assignee, updated; an agent's live or stalled run (state and latest
// report) and the open-request count sit before the title's end. Grouped by sprint, rows drag between sections to change
// their sprint. On a sprint's own screens the work items under a member story
// render nested below it, read-only for membership (they belong to the
// sprint through the story). Rows are roving-focus targets for J/K; clicking
// a row (or Enter) opens the side panel, the title link opens the full page
// with a modifier click.
import { ChevronDown, ChevronRight, MessageSquare, Paperclip, Plus } from 'lucide-react'
import { useState, type MouseEvent } from 'react'
import type { GroupBy, IssueSummary } from '../../api/tracker'
import { useText } from '../../i18n'
import { levelOf } from '../../model/issues'
import { isSprintSection } from '../../model/sprints'
import { paths } from '../../routes/paths'
import { cn, formatDate, HrefLink } from '../../ui'
import { OpenRequestMarker, RunLine } from '../agents/run-status'
import { EstimateBadge } from '../sprints/sprint-ui'
import { SprintHeading, useSprintMove } from '../sprints/sprint-sections'
import { TeamLink } from '../teams/team-picker'
import { setUi, uiStore, useUi } from '../ui-state'
import { GroupHeading } from './hierarchy'
import { PageControls, useIssuePages, type PagedSection } from './issue-pages'
import { IssueSlot } from './issue-window'
import { AssigneePicker, EstimatePicker, IssueProjectPicker, LabelsPicker, PriorityPicker, SprintPicker, StatusPicker } from './properties'
import { useReference } from './use-reference'
import { ProgressBar, StatusIcon, TypeIcon } from './visuals'

/** Drag payload of a row or card (its id). */
export const DRAG_TYPE = 'application/x-tracker-issue'

/** A modified or middle click keeps the browser's own link behavior (new tab, copy). */
export const isPlainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey

/** A sprint member story can disclose its work within the selected projects. */
export type RowOptions = {
  showProject: boolean
  showSprint: boolean
  sprintScreen: boolean
  project?: string[]
  team?: string[]
  milestone?: string[]
  milestoneNames?: ReadonlyMap<string, string>
}

/** What a grouped list or board needs from its page: the grouping, which sections are closed, and the open/new actions. */
export type GroupedProps = {
  groupBy: Exclude<GroupBy, 'none'>
  onToggle: (section: PagedSection) => void
  /** New issue in a section: its epic/story becomes the parent, its sprint the sprint (none for "No epic/story" and the backlog). */
  onNewInGroup: (section: PagedSection) => void
}

type OpenIssue = (issue: { identifier: string }) => void

/** Only the heading presents scoped progress; actions keep the actual parent summary. */
export function SectionHeading({ section, grouped, onOpen, variant }: { section: PagedSection; grouped: GroupedProps; onOpen: OpenIssue; variant: 'section' | 'lane' }) {
  const heading = {
    count: section.count,
    collapsed: section.collapsed,
    onToggle: () => grouped.onToggle(section),
    onNew: () => grouped.onNewInGroup(section),
    variant,
  }
  if (grouped.groupBy === 'sprint') {
    return isSprintSection(section) ? <SprintHeading section={section} scope={section.progress.points.total} {...heading} /> : null
  }
  const scoped = section.header ? { ...section, header: { ...section.header, progress: section.progress } } : section
  return <GroupHeading section={scoped} groupBy={grouped.groupBy} onOpen={onOpen} {...heading} />
}

/** Sections by epic, story or sprint; an empty "No epic/story" section is left out (the backlog stays as a drop target). */
export function GroupedIssueList({ sections, grouped, onOpen, rows }: { sections: PagedSection[]; grouped: GroupedProps; onOpen: OpenIssue; rows: RowOptions }) {
  const move = useSprintMove()
  const [over, setOver] = useState<string | null>(null)
  const bySprint = grouped.groupBy === 'sprint'
  return (
    <div className="pb-24">
      {sections.map((section) => (
        <section
          key={section.key}
          aria-label={section.header ? `${section.header.identifier} ${section.header.title}` : section.sprint?.name}
          onDragOver={
            bySprint
              ? (event) => {
                  if (!event.dataTransfer.types.includes(DRAG_TYPE)) return
                  event.preventDefault()
                  event.dataTransfer.dropEffect = 'move'
                  setOver(section.key)
                }
              : undefined
          }
          onDragLeave={bySprint ? (event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setOver((current) => (current === section.key ? null : current)) : undefined}
          onDrop={
            bySprint && isSprintSection(section)
              ? (event) => {
                  event.preventDefault()
                  setOver(null)
                  const id = event.dataTransfer.getData(DRAG_TYPE)
                  const issue = uiStore.state.context.find((candidate) => candidate.id === id)
                  if (issue) move(issue, section)
                }
              : undefined
          }
          className={cn(over === section.key && 'bg-accent-soft/50 ring-1 ring-accent-line ring-inset')}
        >
          <SectionHeading section={section} grouped={grouped} onOpen={onOpen} variant="section" />
          <div id={`group-rows-${section.key}`} hidden={section.collapsed} className={cn(bySprint && !section.count && 'min-h-6')}>
            {section.reader}
            <ul>
              {section.issues.map((issue, index) => (
                <IssueSlot key={issue.id} issue={issue} index={index} count={section.count}>
                  <IssueRow issue={issue} onOpen={onOpen} rows={rows} draggable={bySprint} />
                </IssueSlot>
              ))}
            </ul>
            <PageControls page={section.page} count={section.count} />
          </div>
        </section>
      ))}
    </div>
  )
}

export function IssueList({ section, onOpen, onNewIssue, rows }: { section: PagedSection; onOpen: (issue: { identifier: string }) => void; onNewIssue: (statusId: string) => void; rows: RowOptions }) {
  const { t } = useText()
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set())
  return (
    <div className="pb-24">
      {section.columns.map(({ status, count, issues, page, reader }) => count > 0 && (
        <section key={status.id} aria-labelledby={`group-${status.id}`}>
          <h2 id={`group-${status.id}`} className="sticky top-0 z-[1] flex h-9 items-center gap-2 border-y border-line bg-stone-50/95 px-4 text-[13px] font-medium text-stone-700 backdrop-blur sm:px-6">
            <button
              type="button"
              aria-expanded={!collapsed.has(status.id)}
              aria-controls={`status-rows-${status.id}`}
              onClick={(event) => {
                // A sticky heading can be thousands of pixels below its section's start.
                // Keep that heading in view when its rows disappear.
                const section = event.currentTarget.closest('section')
                if (section && section.getBoundingClientRect().top < event.currentTarget.getBoundingClientRect().top - 2) {
                  section.scrollIntoView({ block: 'start' })
                }
                setCollapsed((current) => {
                  const next = new Set(current)
                  if (next.has(status.id)) next.delete(status.id)
                  else next.add(status.id)
                  return next
                })
              }}
              className="flex h-full min-w-0 items-center gap-2 text-left"
            >
              <ChevronDown aria-hidden className={cn('size-4 text-stone-500', collapsed.has(status.id) && '-rotate-90')} />
              <StatusIcon status={status} />
              <span className="truncate">{status.name}</span>
              <span className="shrink-0 text-xs text-stone-500 tabular-nums">{count}</span>
            </button>
            <button
              type="button"
              aria-label={t('tracker.list.newInStatus', { status: status.name })}
              title={t('tracker.list.newInStatus', { status: status.name })}
              onClick={() => onNewIssue(status.id)}
              className="ml-auto flex size-6 items-center justify-center rounded text-stone-400 hover:bg-stone-200/60 hover:text-stone-700"
            >
              <Plus aria-hidden className="size-3.5" />
            </button>
          </h2>
          <div id={`status-rows-${status.id}`} hidden={collapsed.has(status.id)}>
            {!collapsed.has(status.id) ? (
              <>
                {reader}
                <ul>
                  {issues.map((issue, index) => (
                    <IssueSlot key={issue.id} issue={issue} index={index} count={count}>
                      <IssueRow issue={issue} onOpen={onOpen} rows={rows} />
                    </IssueSlot>
                  ))}
                </ul>
                <PageControls page={page} count={count} />
              </>
            ) : null}
          </div>
        </section>
      ))}
    </div>
  )
}

function IssueRow({ issue, onOpen, rows, draggable = false }: { issue: IssueSummary; onOpen: (issue: { identifier: string }) => void; rows: RowOptions; draggable?: boolean }) {
  const { t, locale } = useText()
  const focused = useUi((state) => state.focusedId === issue.id)
  const selected = useUi((state) => state.selectedIds.includes(issue.id))
  const toggle = () => setUi((state) => ({ selectedIds: state.selectedIds.includes(issue.id) ? state.selectedIds.filter((id) => id !== issue.id) : [...state.selectedIds, issue.id] }))
  const [expanded, setExpanded] = useState(false)
  return (
    <>
      <div
        data-issue-row={issue.id}
        tabIndex={focused ? 0 : -1}
        role="group"
        aria-label={`${issue.identifier} ${issue.title}`}
        draggable={draggable || undefined}
        onDragStart={
          draggable
            ? (event) => {
                event.dataTransfer.setData(DRAG_TYPE, issue.id)
                event.dataTransfer.setData('text/plain', issue.identifier)
                event.dataTransfer.effectAllowed = 'move'
              }
            : undefined
        }
        onFocus={(event) => {
          if (event.target === event.currentTarget) setUi({ focusedId: issue.id })
        }}
        onClick={(event) => {
          setUi({ focusedId: issue.id })
          if ((event.target as HTMLElement).closest('button, a, input, [role="dialog"]')) return
          onOpen(issue)
        }}
        className={cn(
          'group relative flex h-10 scroll-mt-12 cursor-default items-center gap-1 border-b border-stone-100 pr-3 pl-2 text-[13px] hover:bg-stone-50 focus:outline-none sm:pr-6 sm:pl-4',
          focused && 'bg-stone-50 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent',
          selected && 'bg-accent-soft/60 hover:bg-accent-soft',
          draggable && 'cursor-grab active:cursor-grabbing'
        )}
      >
        <label className={cn('flex size-6 shrink-0 items-center justify-center rounded', !selected && 'opacity-0 group-hover:opacity-100 focus-within:opacity-100')}>
          <input type="checkbox" checked={selected} onChange={toggle} className="size-3.5 accent-[var(--color-accent)]" />
          <span className="sr-only">{t('tracker.list.select', { identifier: issue.identifier })}</span>
        </label>
        <PriorityPicker issue={issue} />
        <span className="w-16 shrink-0 truncate font-mono text-xs text-stone-500 tabular-nums">{issue.identifier}</span>
        <StatusPicker issue={issue} />
        {rows.sprintScreen && issue.type === 'story' ? <WorkToggle story={issue} expanded={expanded} onToggle={() => setExpanded(!expanded)} /> : null}
        {levelOf(issue.type) > 0 ? (
          <span className="ml-1 flex shrink-0 items-center" title={t(`tracker.type.${issue.type}`)}>
            <TypeIcon type={issue.type} />
            <span className="sr-only">{t(`tracker.type.${issue.type}`)}</span>
          </span>
        ) : null}
        <HrefLink
          href={paths.issue(issue.identifier)}
          draggable={false}
          className="ml-1 min-w-0 flex-1 truncate font-medium text-stone-800 hover:text-stone-950"
          onClick={(event) => {
            if (!isPlainClick(event)) return
            event.preventDefault()
            setUi({ focusedId: issue.id })
            onOpen(issue)
          }}
        >
          {issue.title}
        </HrefLink>
        {issue.activeRun ? <RunLine run={issue.activeRun} variant="row" /> : null}
        <OpenRequestMarker count={issue.openRequestCount} />
        <span className="hidden min-w-0 items-center gap-2 md:flex">
          {issue.progress ? <ProgressBar progress={issue.progress} /> : null}
          {rows.showProject && issue.projectId ? <IssueProjectPicker issue={issue} /> : null}
          {issue.teamId && rows.team?.length !== 1 ? <TeamLink id={issue.teamId} /> : null}
          {issue.milestoneId && rows.milestoneNames?.has(issue.milestoneId) ? (
            <span className="max-w-32 truncate text-xs text-stone-600" title={t('tracker.milestone.label')}>{rows.milestoneNames.get(issue.milestoneId)}</span>
          ) : null}
          {rows.showSprint ? <SprintPicker issue={issue} /> : null}
          <LabelsPicker issue={issue} />
          {issue.commentCount > 0 ? (
            <span className="flex items-center gap-0.5 text-xs text-stone-400" title={t('tracker.list.comments', { count: issue.commentCount })}>
              <MessageSquare aria-hidden className="size-3.5" />
              <span className="sr-only">{t('tracker.list.comments', { count: issue.commentCount })}</span>
              <span aria-hidden>{issue.commentCount}</span>
            </span>
          ) : null}
          {issue.attachmentCount > 0 ? (
            <span className="flex items-center gap-0.5 text-xs text-stone-400" title={t('tracker.list.attachments', { count: issue.attachmentCount })}>
              <Paperclip aria-hidden className="size-3.5" />
              <span className="sr-only">{t('tracker.list.attachments', { count: issue.attachmentCount })}</span>
              <span aria-hidden>{issue.attachmentCount}</span>
            </span>
          ) : null}
        </span>
        <EstimatePicker issue={issue} />
        <time dateTime={issue.updatedAt} className="hidden w-20 shrink-0 text-right text-xs text-stone-400 sm:block">
          {formatDate(issue.updatedAt, locale)}
        </time>
        <AssigneePicker issue={issue} />
      </div>
      {expanded && rows.sprintScreen && issue.type === 'story' ? <NestedWork story={issue} rows={rows} onOpen={onOpen} /> : null}
    </>
  )
}

export function WorkToggle({ story, expanded, onToggle }: { story: IssueSummary; expanded: boolean; onToggle: () => void }) {
  const { t } = useText()
  const name = t('tracker.sprint.nestedLabel', { identifier: story.identifier })
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-controls={expanded ? `work-${story.id}` : undefined}
      aria-label={expanded ? t('tracker.group.collapse', { name }) : t('tracker.group.expand', { name })}
      title={name}
      onClick={onToggle}
      className="flex size-6 shrink-0 items-center justify-center rounded text-stone-500 hover:bg-stone-200/60 hover:text-stone-900"
    >
      {expanded ? <ChevronDown aria-hidden className="size-4" /> : <ChevronRight aria-hidden className="size-4" />}
    </button>
  )
}

/** A member story's work is in the sprint through the story, not through its own sprint facet. */
export function NestedWork({ story, rows, onOpen, compact = false }: { story: IssueSummary; rows: RowOptions; onOpen: OpenIssue; compact?: boolean }) {
  const { t } = useText()
  const { statusById } = useReference()
  const page = useIssuePages({ story: [story.id], project: rows.project, team: rows.team, milestone: rows.milestone }, 'number')
  return (
    <div id={`work-${story.id}`} className={cn(compact ? 'mt-2 border-t border-stone-100 pt-1.5' : 'border-b border-stone-100 bg-stone-50/40 py-1')}>
      {!page.isPending && !page.error && !page.items.length ? <p className={cn('text-xs text-stone-500', !compact && 'pl-14')}>{t('tracker.list.noNestedWork')}</p> : null}
      <ul aria-label={t('tracker.sprint.nestedLabel', { identifier: story.identifier })} className={cn(compact && 'space-y-0.5')}>
      {page.items.map((child) => (
        <li key={child.id} className={cn('flex items-center gap-1.5 text-xs', compact ? 'h-6' : 'h-8 pr-3 pl-14 sm:pr-6 sm:pl-[4.5rem]')}>
          <StatusIcon status={statusById.get(child.statusId)} />
          <span className="shrink-0 font-mono text-stone-500 tabular-nums">{child.identifier}</span>
          <HrefLink
            href={paths.issue(child.identifier)}
            draggable={false}
            className="min-w-0 flex-1 truncate text-stone-700 hover:text-stone-950 hover:underline"
            onClick={(event) => {
              if (!isPlainClick(event)) return
              event.preventDefault()
              onOpen(child)
            }}
          >
            {child.title}
          </HrefLink>
          {child.estimate ? <EstimateBadge size={child.estimate} /> : null}
          {compact ? null : (
            <span className="hidden shrink-0 text-[11px] text-stone-400 sm:inline">
              {/* Lineage-exclusive allows another sprint; otherwise it belongs here through the story. */}
              {child.sprint ? child.sprint.name : t('tracker.sprint.through', { identifier: story.identifier })}
            </span>
          )}
        </li>
      ))}
      </ul>
      <PageControls page={page} />
    </div>
  )
}
