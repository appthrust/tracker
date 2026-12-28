// Pure rules of the project timeline: which days a window shows at each scale
// around the month in the URL, where bars and milestones sit in it, and which
// projects have nothing to place. Days are whole numbers since 1970-01-01 in
// UTC, so leap days, year ends and years 0001–9999 need no special cases. A
// project with only one date is a point: nothing here invents the other end.
import type { TimelineMarker } from '../../api/tracker'
import type { ProjectSummary } from './project-rules'

const DAY_MS = 86_400_000

export type TimelineScale = 'week' | 'month' | 'quarter'
export const TIMELINE_SCALES: readonly TimelineScale[] = ['week', 'month', 'quarter']

/** Columns shown, how many of them come before the focused month's, and how many one step moves (weeks step by month instead). */
const SCALE = {
  week: { count: 12, lead: 0 },
  month: { count: 6, lead: 1, step: 3, months: 1 },
  quarter: { count: 8, lead: 1, step: 4, months: 3 },
} as const

export const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / DAY_MS
export const dateOfDay = (day: number) => new Date(day * DAY_MS)
/** The YYYY-MM month holding `day`. */
export const monthOfDay = (day: number) => dateOfDay(day).toISOString().slice(0, 7)

// 0001-01-01 is a Monday, so weeks counted from it start on Mondays.
const FIRST_DAY = dayNumber('0001-01-01')
const LAST_DAY = dayNumber('9999-12-31')

/** Months since January of year 1. */
function monthOf(day: number): number {
  const date = dateOfDay(day)
  return (date.getUTCFullYear() - 1) * 12 + date.getUTCMonth()
}

function monthStart(month: number): number {
  // Date.UTC reads years 0–99 as 1900–1999; setUTCFullYear does not.
  return new Date(0).setUTCFullYear(1 + Math.floor(month / 12), month % 12, 1) / DAY_MS
}

function columnOf(scale: TimelineScale, day: number): number {
  return scale === 'week' ? Math.floor((day - FIRST_DAY) / 7) : Math.floor(monthOf(day) / SCALE[scale].months)
}

function columnStart(scale: TimelineScale, column: number): number {
  return scale === 'week' ? FIRST_DAY + column * 7 : monthStart(column * SCALE[scale].months)
}

export type TimelineWindow = {
  scale: TimelineScale
  /** First day of each column. */
  columns: number[]
  start: number
  /** Exclusive. */
  end: number
  /** The last day to name; the final week of 9999 runs past it. */
  last: number
  /** The YYYY-MM month to focus one step back or on; null at either end of the calendar. */
  previous: string | null
  next: string | null
}

/** The window showing all of `month` (YYYY-MM), kept within years 0001–9999. */
export function timelineWindow(scale: TimelineScale, month: string): TimelineWindow {
  const { count, lead } = SCALE[scale]
  const lastFirst = columnOf(scale, LAST_DAY) - count + 1
  const first = Math.min(Math.max(columnOf(scale, dayNumber(`${month}-01`)) - lead, 0), lastFirst)
  const start = columnStart(scale, first)
  const end = columnStart(scale, first + count)
  let previous: number
  let next: number
  if (scale === 'week') {
    // The nearest months whose first week is an earlier or a later one than this window's.
    const current = monthOf(start)
    previous = columnOf(scale, monthStart(current)) < first ? monthStart(current) : monthStart(Math.max(current - 1, 0))
    next = columnOf(scale, monthStart(current + 1)) > first ? monthStart(current + 1) : monthStart(current + 2)
  } else {
    const { step } = SCALE[scale]
    previous = columnStart(scale, Math.max(first + lead - step, 0))
    next = columnStart(scale, Math.min(first + step, lastFirst) + lead)
  }
  return {
    scale,
    columns: Array.from({ length: count }, (_, index) => columnStart(scale, first + index)),
    start,
    end,
    last: Math.min(end - 1, LAST_DAY),
    previous: first > 0 ? monthOfDay(previous) : null,
    next: first < lastFirst ? monthOfDay(next) : null,
  }
}

/** Neighbouring columns under one heading: weeks by the month they start in, months and quarters by year. */
export function columnGroups({ scale, columns }: Pick<TimelineWindow, 'scale' | 'columns'>): { start: number; span: number }[] {
  const keyOf = (day: number) => (scale === 'week' ? monthOf(day) : dateOfDay(day).getUTCFullYear())
  const groups: { start: number; span: number }[] = []
  for (const start of columns) {
    const group = groups.at(-1)
    if (group && keyOf(group.start) === keyOf(start)) group.span += 1
    else groups.push({ start, span: 1 })
  }
  return groups
}

/** A day's place in the window as a percentage; 0–100 inside it. */
export const positionOf = ({ start, end }: TimelineWindow, day: number) => ((day - start) / (end - start)) * 100

/** `range`: from the start through the target day. `start` / `target`: the one known date, with `left` = `right`. */
export type TimelineBar = { kind: 'range' | 'start' | 'target'; left: number; right: number; startsBefore: boolean; endsAfter: boolean }

/** The project's bar within the window, in percentages, or null when its dates are elsewhere or unset. */
export function projectBar({ startDate, targetDate }: Pick<ProjectSummary, 'startDate' | 'targetDate'>, window: TimelineWindow): TimelineBar | null {
  const start = startDate === null ? null : dayNumber(startDate)
  // The target day itself counts, so the bar ends with that day.
  const end = targetDate === null ? null : dayNumber(targetDate) + 1
  if (start !== null && end !== null) {
    if (start >= window.end || end <= window.start) return null
    return {
      kind: 'range',
      left: positionOf(window, Math.max(start, window.start)),
      right: positionOf(window, Math.min(end, window.end)),
      startsBefore: start < window.start,
      endsAfter: end > window.end,
    }
  }
  if (start !== null && inWindow(window, start)) return point('start', positionOf(window, start))
  if (end !== null && inWindow(window, end - 1)) return point('target', positionOf(window, end))
  return null
}

const point = (kind: 'start' | 'target', at: number): TimelineBar => ({ kind, left: at, right: at, startsBefore: false, endsAfter: false })

export const inWindow = ({ start, end }: TimelineWindow, day: number) => day >= start && day < end

export type TimelineRow = { project: ProjectSummary; markers: TimelineMarker[] }

/** For a row with nothing in the window: its nearest day on each side. */
export function nearestOutside({ project, markers }: TimelineRow, window: TimelineWindow): { before: number | null; after: number | null } {
  let before: number | null = null
  let after: number | null = null
  for (const date of [project.startDate, project.targetDate, ...markers.map((marker) => marker.targetDate)]) {
    if (date === null) continue
    const day = dayNumber(date)
    if (day < window.start) before = before === null ? day : Math.max(before, day)
    else if (day >= window.end) after = after === null ? day : Math.min(after, day)
  }
  return { before, after }
}

/** Rows by their earliest date, then name; projects without any date of their own or a dated milestone apart, in the order given. */
export function scheduleProjects(projects: readonly ProjectSummary[], markers: readonly TimelineMarker[]): { rows: TimelineRow[]; undated: ProjectSummary[] } {
  const byProject = new Map<string, TimelineMarker[]>()
  for (const marker of markers) {
    const own = byProject.get(marker.projectId)
    if (own) own.push(marker)
    else byProject.set(marker.projectId, [marker])
  }
  const dated: (TimelineRow & { first: string })[] = []
  const undated: ProjectSummary[] = []
  for (const project of projects) {
    const own = byProject.get(project.id) ?? []
    // Markers arrive in date order.
    const first = [project.startDate ?? project.targetDate, own[0]?.targetDate].filter((date) => date != null).sort()[0]
    if (first) dated.push({ project, markers: own, first })
    else undated.push(project)
  }
  dated.sort((a, b) => (a.first < b.first ? -1 : a.first > b.first ? 1 : a.project.name.localeCompare(b.project.name)))
  return { rows: dated, undated }
}

/** Half the space a milestone's diamond takes, in pixels. */
const MARKER_HALF = 8
const MARKER_GAP = 6
const LABEL_MAX = 150

/** A safe estimate of 11px text; the label truncates where it falls short. */
export function labelWidth(text: string): number {
  let width = 4
  for (const char of text) width += char.codePointAt(0)! > 0x2e7f ? 11.5 : 6.5
  return Math.min(Math.ceil(width), LABEL_MAX)
}

export type MarkerPlace = { left: number; width: number; lane: number; /** The label sits left of the diamond. */ flipped: boolean }

/**
 * Pixel boxes for diamonds at `x` (ascending) with their labels: right of the
 * diamond, or left of it near the end of the track, in the first lane where
 * the box covers no earlier one.
 */
export function placeMarkers(markers: readonly { x: number; label: number }[], trackWidth: number): MarkerPlace[] {
  const laneEnds: number[] = []
  return markers.map(({ x, label }) => {
    const roomRight = trackWidth - x - MARKER_HALF
    const roomLeft = x - MARKER_HALF
    const flipped = label > roomRight && roomLeft > roomRight
    const text = Math.max(0, Math.min(label, flipped ? roomLeft : roomRight))
    const left = x - MARKER_HALF - (flipped ? text : 0)
    const width = MARKER_HALF * 2 + text
    const free = laneEnds.findIndex((end) => end + MARKER_GAP <= left)
    const lane = free === -1 ? laneEnds.length : free
    laneEnds[lane] = left + width
    return { left, width, lane, flipped }
  })
}
