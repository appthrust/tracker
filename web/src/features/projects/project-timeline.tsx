// `/projects/timeline`: the portfolio's projects against the calendar. One bar
// runs from start through target; a single date is a short fading stub, because
// the other end is unknown. Milestones are dated diamonds that open their
// issues. A row with nothing in the period offers the way to its nearest date,
// and projects without any date are listed below. The axis and bars are for
// the eye only: each row says its dates, health and progress in text.
import type { UseQueryResult } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, RotateCw } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import type { LabelColor, TimelineMarker } from '../../api/tracker'
import type { MessageId } from '../../copy'
import { useText } from '../../i18n'
import { listHref, paths } from '../../routes/paths'
import { Button, cn, HrefLink, IconButton, Loading, Notice } from '../../ui'
import { ProjectSwatch } from '../issues/projects'
import { COLOR_DOT, ProgressBar } from '../issues/visuals'
import { useToday } from '../sprints/sprint-ui'
import { isPastTarget, type ProjectSummary } from './project-rules'
import { HealthAction } from './project-updates'
import {
  columnGroups,
  dateOfDay,
  dayNumber,
  inWindow,
  labelWidth,
  monthOfDay,
  nearestOutside,
  placeMarkers,
  positionOf,
  projectBar,
  scheduleProjects,
  TIMELINE_SCALES,
  timelineWindow,
  type TimelineBar,
  type TimelineRow,
  type TimelineScale,
  type TimelineWindow,
} from './timeline-rules'

const SCALE_TEXT: Record<TimelineScale, MessageId> = {
  week: 'tracker.timeline.week',
  month: 'tracker.timeline.month',
  quarter: 'tracker.timeline.quarter',
}

/** A YYYY-MM month to show; undefined follows today. */
type ShowMonth = (month: string | undefined) => void

/** The info column and the track, side by side from `lg`; the axis and every row share it. */
const ROW_GRID = 'lg:grid lg:grid-cols-[17rem_minmax(0,1fr)]'
const TRACK_PADDING = 'px-3 sm:px-4 lg:pl-0'
const LANE_HEIGHT = 26

type Dates = { full: Intl.DateTimeFormat; day: Intl.DateTimeFormat }

function useDates(): Dates {
  const { locale } = useText()
  return useMemo(
    () => ({
      full: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }),
      day: new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
    }),
    [locale]
  )
}

/** Period and scale controls around the page's results; `children` receives how to draw a set of projects on the calendar. */
export function ProjectTimeline({
  scale,
  month,
  onScale,
  onMonth,
  markers,
  children,
}: {
  scale: TimelineScale
  /** YYYY-MM; absent follows today. */
  month?: string
  onScale: (scale: TimelineScale) => void
  onMonth: ShowMonth
  markers: UseQueryResult<TimelineMarker[]>
  children: (render: (projects: readonly ProjectSummary[]) => ReactNode) => ReactNode
}) {
  const { t } = useText()
  const today = dayNumber(useToday())
  const dates = useDates()
  const window = timelineWindow(scale, month ?? monthOfDay(today))

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex items-center gap-1">
          <IconButton tone="secondary" label={t('tracker.timeline.previous')} icon={<ChevronLeft />} disabled={window.previous === null} onClick={() => onMonth(window.previous ?? undefined)} />
          <Button size="sm" onClick={() => onMonth(undefined)}>
            {t('tracker.chart.today')}
          </Button>
          <IconButton tone="secondary" label={t('tracker.timeline.next')} icon={<ChevronRight />} disabled={window.next === null} onClick={() => onMonth(window.next ?? undefined)} />
        </div>
        <h2 aria-live="polite" className="text-sm font-semibold text-stone-900 tabular-nums max-sm:order-last max-sm:w-full">
          {dates.full.formatRange(dateOfDay(window.start), dateOfDay(window.last))}
        </h2>
        <div role="group" aria-label={t('tracker.timeline.scale')} className="ml-auto flex items-center gap-0.5 rounded-md bg-stone-100 p-0.5">
          {TIMELINE_SCALES.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={scale === value}
              onClick={() => onScale(value)}
              className={cn('h-9 rounded px-2.5 text-xs whitespace-nowrap focus-visible:-outline-offset-2 md:h-7', scale === value ? 'bg-white font-medium text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900')}
            >
              {t(SCALE_TEXT[value])}
            </button>
          ))}
        </div>
      </div>
      {markers.isError ? (
        <Notice
          tone="warning"
          actions={
            <Button size="sm" icon={<RotateCw />} loading={markers.isFetching} onClick={() => void markers.refetch()}>
              {t('tracker.common.retry')}
            </Button>
          }
        >
          {t('tracker.timeline.markersFailed')}
        </Notice>
      ) : null}
      {markers.isPending ? <Loading /> : children((projects) => <Schedule projects={projects} markers={markers.data} window={window} today={today} dates={dates} onMonth={onMonth} />)}
    </div>
  )
}

type Calendar = { window: TimelineWindow; today: number; dates: Dates; onMonth: ShowMonth }

/** `markers` undefined: they never loaded, so a project without dates of its own is shown but not called unscheduled. */
function Schedule({ projects, markers, ...calendar }: { projects: readonly ProjectSummary[]; markers: readonly TimelineMarker[] | undefined } & Calendar) {
  const { t } = useText()
  const headingId = useId()
  const { rows, undated } = useMemo(() => scheduleProjects(projects, markers ?? []), [projects, markers])
  const undatedList = (
    <ul className="divide-y divide-stone-100 rounded-lg border border-line bg-white">
      {undated.map((project) => (
        <li key={project.id} className="px-3 py-3 sm:px-4">
          <ProjectInfo project={project} dates={calendar.dates} />
        </li>
      ))}
    </ul>
  )
  return (
    <div className="space-y-6">
      {rows.length > 0 ? <Board rows={rows} {...calendar} /> : null}
      {undated.length === 0 ? null : markers === undefined ? (
        undatedList
      ) : (
        <section aria-labelledby={headingId}>
          <h3 id={headingId} className="text-sm font-semibold text-stone-900">
            {t('tracker.timeline.unscheduled', { count: undated.length })}
          </h3>
          <p className="mt-0.5 mb-2 text-xs text-stone-500">{t('tracker.timeline.unscheduledLead')}</p>
          {undatedList}
        </section>
      )}
    </div>
  )
}

function Board({ rows, window, today, dates, onMonth }: { rows: readonly TimelineRow[] } & Calendar) {
  const { t } = useText()
  const axis = useRef<HTMLDivElement>(null)
  // Every track is as wide as the axis, so one measurement places all labels.
  const [trackWidth, setTrackWidth] = useState(0)
  useLayoutEffect(() => {
    const element = axis.current!
    const measure = () => setTrackWidth(element.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])
  const todayAt = inWindow(window, today) ? positionOf(window, today + 0.5) : null
  // Column lines as one background shared by the rows, not an element per column and row.
  const lines = window.columns
    .slice(1)
    .map((day) => {
      const at = `${positionOf(window, day)}%`
      return `transparent calc(${at} - 0.5px), var(--color-line) calc(${at} - 0.5px), var(--color-line) calc(${at} + 0.5px), transparent calc(${at} + 0.5px)`
    })
    .join(', ')

  return (
    <div>
      <div className="rounded-lg border border-line bg-white">
        <div aria-hidden className={cn('sticky top-0 z-10 rounded-t-lg border-b border-line bg-stone-50', ROW_GRID)}>
          <div className="max-lg:hidden" />
          <div className={TRACK_PADDING}>
            <Axis ref={axis} window={window} todayAt={todayAt} />
          </div>
        </div>
        <ul aria-label={t('tracker.nav.projectTimeline')} className="divide-y divide-stone-100">
          {rows.map((row) => (
            <Row key={row.project.id} row={row} window={window} todayAt={todayAt} background={`linear-gradient(to right, ${lines})`} trackWidth={trackWidth} dates={dates} onMonth={onMonth} />
          ))}
        </ul>
      </div>
      <Legend today={dates.full.format(dateOfDay(today))} />
    </div>
  )
}

/** Two header lines: the year (or month, for weeks) and each column's own name. */
function Axis({ ref, window, todayAt }: { ref: Ref<HTMLDivElement>; window: TimelineWindow; todayAt: number | null }) {
  const { t, locale } = useText()
  const format = useMemo(() => {
    const of = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' })
    return { year: of({ year: 'numeric' }), month: of({ month: 'short' }), yearMonth: of({ year: 'numeric', month: 'short' }) }
  }, [locale])
  const { scale } = window
  const columnText = (day: number) => {
    const date = dateOfDay(day)
    if (scale === 'week') return String(date.getUTCDate())
    return scale === 'month' ? format.month.format(date) : t('tracker.timeline.quarterLabel', { quarter: date.getUTCMonth() / 3 + 1 })
  }
  // A month with room for fewer than three weeks drops the year; the period above the chart carries it.
  const groupText = (day: number, span: number) => (scale === 'week' ? (span < 3 ? format.month : format.yearMonth) : format.year).format(dateOfDay(day))
  const columnEnd = (index: number) => window.columns[index] ?? window.end
  const box = (from: number, to: number) => ({ left: `${positionOf(window, from)}%`, width: `${positionOf(window, to) - positionOf(window, from)}%` })
  let column = 0
  return (
    <div ref={ref} className="relative h-12 text-[11px] whitespace-nowrap tabular-nums">
      {columnGroups(window).map(({ start, span }) => {
        column += span
        return (
          <span key={start} className="absolute top-1.5 overflow-hidden border-l border-stone-300 pl-1 font-medium text-stone-700" style={box(start, columnEnd(column))}>
            {groupText(start, span)}
          </span>
        )
      })}
      {window.columns.map((day, index) => (
        <span key={day} className="absolute bottom-1.5 overflow-hidden border-l border-line pl-1 text-stone-500" style={box(day, columnEnd(index + 1))}>
          {columnText(day)}
        </span>
      ))}
      {todayAt === null ? null : <span className="absolute bottom-0 -ml-1 size-0 border-x-4 border-t-[5px] border-x-transparent border-t-busy" style={{ left: `${todayAt}%` }} />}
    </div>
  )
}

function Row({ row, window, todayAt, background, trackWidth, dates, onMonth }: { row: TimelineRow; todayAt: number | null; background: string; trackWidth: number } & Omit<Calendar, 'today'>) {
  const { t } = useText()
  const { project } = row
  const link = useRef<HTMLAnchorElement>(null)
  const bar = projectBar(project, window)
  const shown = row.markers.filter((marker) => inWindow(window, dayNumber(marker.targetDate)))
  const labels = shown.map((marker) => dates.day.format(dateOfDay(dayNumber(marker.targetDate))))
  const places = placeMarkers(
    shown.map((marker, index) => ({ x: (positionOf(window, dayNumber(marker.targetDate) + 0.5) / 100) * trackWidth, label: labelWidth(`${marker.name} ${labels[index]}`) })),
    trackWidth
  )
  const lanes = places.reduce((count, { lane }) => Math.max(count, lane + 1), 0)
  const outside = bar || shown.length > 0 ? null : nearestOutside(row, window)
  const jump = (day: number, side: 'before' | 'after') => {
    const date = dates.full.format(dateOfDay(day))
    return (
      <Button
        size="sm"
        className={cn('tabular-nums', side === 'after' && 'ml-auto')}
        aria-label={t('tracker.timeline.jump', { date, name: project.name })}
        onClick={() => {
          // This button goes away once the row is in view; keep the keyboard on the row.
          link.current?.focus({ preventScroll: true })
          onMonth(monthOfDay(day))
        }}
      >
        {side === 'before' ? <ArrowLeft aria-hidden /> : null}
        {date}
        {side === 'after' ? <ArrowRight aria-hidden /> : null}
      </Button>
    )
  }

  return (
    <li className={ROW_GRID}>
      <ProjectInfo project={project} dates={dates} linkRef={link} className="px-3 pt-3 sm:px-4 lg:pb-3" />
      <div className={TRACK_PADDING}>
        <div className="relative flex h-full flex-col justify-center gap-1.5 pt-2 pb-3 lg:pt-3" style={{ backgroundImage: background }}>
          {todayAt === null ? null : <span aria-hidden data-timeline-today className="absolute inset-y-0 -ml-px w-0.5 bg-busy/60" style={{ left: `${todayAt}%` }} />}
          {bar ? <Bar bar={bar} color={project.color} /> : null}
          {shown.length > 0 ? (
            <div className="relative" style={{ height: lanes * LANE_HEIGHT }}>
              {shown.map((marker, index) => {
                const { left, width, lane, flipped } = places[index]!
                const label = t('tracker.timeline.milestone', { name: marker.name, date: dates.full.format(dateOfDay(dayNumber(marker.targetDate))) })
                return (
                  <HrefLink
                    key={marker.id}
                    href={listHref(paths.issues, { filter: { milestone: [marker.id] }, project: project.id })}
                    aria-label={label}
                    title={label}
                    className={cn('absolute flex h-6 scroll-mt-16 items-center rounded text-[11px] text-stone-800 hover:underline focus-visible:outline-offset-0', flipped && 'flex-row-reverse')}
                    style={{ left, width, top: lane * LANE_HEIGHT }}
                  >
                    <span className="flex size-4 shrink-0 items-center justify-center">
                      <span className="size-2.5 rotate-45 rounded-[2px] bg-stone-800 ring-2 ring-white" />
                    </span>
                    <span className="flex min-w-0 gap-1 rounded bg-white/90 px-0.5">
                      <span className="truncate">{marker.name}</span>
                      <span className="shrink-0 text-stone-500 tabular-nums">{labels[index]}</span>
                    </span>
                  </HrefLink>
                )
              })}
            </div>
          ) : null}
          {outside ? (
            <div className="relative flex gap-2">
              {outside.before === null ? null : jump(outside.before, 'before')}
              {outside.after === null ? null : jump(outside.after, 'after')}
            </div>
          ) : null}
        </div>
      </div>
    </li>
  )
}

/** The narrowest bar that can still be seen. */
const BAR_MIN = '6px'
const FADE_RIGHT = 'linear-gradient(to right, black 15%, transparent)'
const FADE_LEFT = 'linear-gradient(to left, black 15%, transparent)'

/** A full bar, squared off where it runs past the period; one date is a stub fading toward the end nobody has set. */
function Bar({ bar: { kind, left, right, startsBefore, endsAfter }, color }: { bar: TimelineBar; color: string }) {
  const fill = COLOR_DOT[(color in COLOR_DOT ? color : 'gray') as LabelColor]
  return (
    <div aria-hidden className="relative h-3.5 overflow-hidden">
      {kind === 'range' ? (
        <span
          data-timeline-bar={kind}
          className={cn('absolute inset-y-0 rounded ring-1 ring-black/15 ring-inset', fill, startsBefore && 'rounded-l-none', endsAfter && 'rounded-r-none')}
          style={{ left: `min(${left}%, 100% - ${BAR_MIN})`, width: `max(${right - left}%, ${BAR_MIN})` }}
        />
      ) : kind === 'start' ? (
        <span data-timeline-bar={kind} className={cn('absolute inset-y-0 w-12 rounded-l', fill)} style={{ left: `min(${left}%, 100% - ${BAR_MIN})`, maskImage: FADE_RIGHT }} />
      ) : (
        <span data-timeline-bar={kind} className={cn('absolute inset-y-0 w-12 rounded-r', fill)} style={{ right: `min(${100 - right}%, 100% - ${BAR_MIN})`, maskImage: FADE_LEFT }} />
      )}
    </div>
  )
}

function ProjectInfo({ project, dates, linkRef, className }: { project: ProjectSummary; dates: Dates; linkRef?: Ref<HTMLAnchorElement>; className?: string }) {
  const { t } = useText()
  const today = useToday()
  const { startDate, targetDate, progress } = project
  const start = startDate === null ? null : dateOfDay(dayNumber(startDate))
  const target = targetDate === null ? null : dateOfDay(dayNumber(targetDate))
  return (
    <div className={cn('flex min-w-0 gap-2.5', className)}>
      <ProjectSwatch color={project.color} className="mt-1.5" />
      <div className="min-w-0 flex-1">
        <HrefLink ref={linkRef} href={paths.project(project.id)} className={cn('scroll-mt-16 rounded text-sm font-medium break-words hover:underline', project.archived ? 'text-stone-600' : 'text-stone-900')}>
          {project.name}
        </HrefLink>
        <p className="mt-0.5 text-xs text-stone-600 tabular-nums">
          {start && target
            ? dates.full.formatRange(start, target)
            : start
              ? t('tracker.timeline.startOnly', { date: dates.full.format(start) })
              : target
                ? t('tracker.timeline.targetOnly', { date: dates.full.format(target) })
                : t('tracker.timeline.undated')}{' '}
          {isPastTarget(project, today) ? <span className="ml-1 font-medium whitespace-nowrap text-busy-ink">{t('tracker.timeline.targetPassed')}</span> : null}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <HealthAction project={project} compact />
          {progress && progress.total > 0 ? (
            <ProgressBar progress={progress} />
          ) : (
            <span className="text-xs text-stone-500">{t(progress ? 'tracker.project.noWork' : 'tracker.project.progressUnavailable')}</span>
          )}
        </div>
      </div>
    </div>
  )
}

function Legend({ today }: { today: string }) {
  const { t } = useText()
  return (
    <ul className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-xs text-stone-600">
      <LegendItem sign={<span className="h-2.5 w-6 rounded bg-stone-500" />}>{t('tracker.timeline.legendRange')}</LegendItem>
      <LegendItem sign={<span className="h-2.5 w-6 rounded-l bg-stone-500" style={{ maskImage: FADE_RIGHT }} />}>{t('tracker.timeline.legendPoint')}</LegendItem>
      <LegendItem sign={<span className="mx-0.5 size-2 rotate-45 rounded-[2px] bg-stone-800" />}>{t('tracker.milestone.label')}</LegendItem>
      <LegendItem sign={<span className="h-3.5 w-0.5 bg-busy" />}>{t('tracker.timeline.legendToday', { date: today })}</LegendItem>
    </ul>
  )
}

function LegendItem({ sign, children }: { sign: ReactNode; children: string }) {
  return (
    <li className="flex items-center gap-1.5">
      <span aria-hidden className="contents">
        {sign}
      </span>
      {children}
    </li>
  )
}
