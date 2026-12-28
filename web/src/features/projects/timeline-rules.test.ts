import { expect, test } from 'bun:test'
import type { TimelineMarker } from '../../api/tracker'
import type { ProjectSummary } from './project-rules'
import { columnGroups, dateOfDay, dayNumber, inWindow, labelWidth, nearestOutside, placeMarkers, projectBar, scheduleProjects, TIMELINE_SCALES, timelineWindow } from './timeline-rules'

const iso = (day: number) => dateOfDay(day).toISOString().slice(0, 10)
const project = (id: string, startDate: string | null = null, targetDate: string | null = null) => ({ id, name: id, startDate, targetDate }) as ProjectSummary
const marker = (id: string, projectId: string, targetDate: string): TimelineMarker => ({ id, projectId, name: id, targetDate })

test('each scale starts its columns on Mondays, months or quarters, leap February included', () => {
  const weeks = timelineWindow('week', '2028-02')
  expect([iso(weeks.start), weeks.columns.length, iso(weeks.last)]).toEqual(['2028-01-31', 12, '2028-04-23'])
  expect(weeks.columns.every((day) => dateOfDay(day).getUTCDay() === 1)).toBe(true)
  const months = timelineWindow('month', '2028-02')
  expect(months.columns.map(iso)).toEqual(['2028-01-01', '2028-02-01', '2028-03-01', '2028-04-01', '2028-05-01', '2028-06-01'])
  expect(months.columns[2]! - months.columns[1]!).toBe(29)
  const quarters = timelineWindow('quarter', '2028-02')
  expect([iso(quarters.start), iso(quarters.columns[1]!), iso(quarters.last)]).toEqual(['2027-10-01', '2028-01-01', '2029-09-30'])
})

test('a step forward and one back return to the same window, across year ends', () => {
  for (const scale of TIMELINE_SCALES) {
    let from = timelineWindow(scale, '2027-10')
    // Far enough for months that start on a Monday and ones that do not.
    for (let step = 0; step < 14; step += 1) {
      const on = timelineWindow(scale, from.next!)
      expect(on.start).toBeGreaterThan(from.start)
      // Neighbouring windows overlap, so nothing falls between them.
      expect(on.start).toBeLessThan(from.end)
      expect(timelineWindow(scale, on.previous!)).toEqual(from)
      from = on
    }
  }
})

test('the calendar ends at years 0001 and 9999 at every scale', () => {
  for (const scale of TIMELINE_SCALES) {
    const first = timelineWindow(scale, '0001-01')
    expect([iso(first.start), first.previous]).toEqual(['0001-01-01', null])
    expect(timelineWindow(scale, first.next!).start).toBeGreaterThan(first.start)
    const last = timelineWindow(scale, '9999-12')
    expect([iso(last.last), last.next]).toEqual(['9999-12-31', null])
    expect(inWindow(last, dayNumber('9999-12-31'))).toBe(true)
    expect(timelineWindow(scale, last.previous!).start).toBeLessThan(last.start)
  }
})

test('column headings group weeks by month and longer columns by year', () => {
  expect(columnGroups(timelineWindow('month', '2026-12')).map(({ start, span }) => [iso(start), span])).toEqual([
    ['2026-11-01', 2],
    ['2027-01-01', 4],
  ])
  // 1 December 2026 is a Tuesday, so its week starts in November.
  const weeks = columnGroups(timelineWindow('week', '2026-12'))
  expect(weeks.map(({ start }) => iso(start).slice(0, 7))).toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
  expect(weeks.reduce((sum, { span }) => sum + span, 0)).toBe(12)
})

test('a bar covers its target day, and is cut where the window ends', () => {
  const window = timelineWindow('month', '2028-02')
  const days = window.end - window.start
  const oneDay = projectBar(project('leap', '2028-02-29', '2028-02-29'), window)!
  expect((oneDay.right - oneDay.left) / 100).toBeCloseTo(1 / days)
  expect(projectBar(project('long', '2020-01-01', '2035-01-01'), window)).toEqual({ kind: 'range', left: 0, right: 100, startsBefore: true, endsAfter: true })
  expect(projectBar(project('exact', '2028-01-01', '2028-06-30'), window)).toEqual({ kind: 'range', left: 0, right: 100, startsBefore: false, endsAfter: false })
  // Touching the window by one day shows; ending the day before does not.
  expect(projectBar(project('touches', '2027-12-01', '2028-01-01'), window)).toMatchObject({ left: 0, startsBefore: true })
  expect(projectBar(project('before', '2027-12-01', '2027-12-31'), window)).toBeNull()
  expect(projectBar(project('after', '2028-07-01', '2028-07-02'), window)).toBeNull()
})

test('one date is a point with no invented length', () => {
  const window = timelineWindow('month', '2028-02')
  expect(projectBar(project('start', '2028-01-01'), window)).toMatchObject({ kind: 'start', left: 0, right: 0 })
  expect(projectBar(project('target', null, '2028-06-30'), window)).toMatchObject({ kind: 'target', left: 100, right: 100 })
  expect(projectBar(project('started', '2027-12-31'), window)).toBeNull()
  expect(projectBar(project('due', null, '2028-07-01'), window)).toBeNull()
  expect(projectBar(project('undated'), window)).toBeNull()
})

test('a row outside the window names its nearest day on each side', () => {
  const window = timelineWindow('month', '2028-02')
  const nearest = (row: Parameters<typeof nearestOutside>[0]) => Object.values(nearestOutside(row, window)).map((day) => (day === null ? null : iso(day)))
  expect(nearest({ project: project('past', '2020-01-01', '2021-03-04'), markers: [] })).toEqual(['2021-03-04', null])
  expect(nearest({ project: project('future', '2031-05-06', '2032-01-01'), markers: [] })).toEqual([null, '2031-05-06'])
  expect(nearest({ project: project('both'), markers: [marker('a', 'both', '2027-12-31'), marker('b', 'both', '2028-07-01')] })).toEqual(['2027-12-31', '2028-07-01'])
})

test('projects are ordered by their earliest date, and only wholly undated ones are set apart', () => {
  const markers = [marker('m1', 'milestones', '2026-05-01'), marker('m2', 'range', '2026-06-01'), marker('m3', 'milestones', '2026-07-01'), marker('m4', 'hidden', '2026-01-01')]
  const { rows, undated } = scheduleProjects([project('undated'), project('target', null, '2026-08-01'), project('range', '2026-03-01', '2026-09-01'), project('b', '2027-01-01'), project('a', '2027-01-01'), project('milestones')], markers)
  expect(rows.map((row) => [row.project.id, row.markers.map(({ id }) => id)])).toEqual([
    ['range', ['m2']],
    ['milestones', ['m1', 'm3']],
    ['target', []],
    ['a', []],
    ['b', []],
  ])
  expect(undated.map(({ id }) => id)).toEqual(['undated'])
})

test('milestone labels never overlap or leave a phone-width track', () => {
  const width = 320
  const markers = [0, 4, 4, 60, 150, 162, 170, 300, 319].map((x) => ({ x, label: labelWidth('A milestone with a long name Jan 12') }))
  const places = placeMarkers(markers, width)
  places.forEach((place, index) => {
    expect(place.left).toBeGreaterThanOrEqual(-8)
    expect(place.left + place.width).toBeLessThanOrEqual(width + 8)
    // The diamond stays on its day whichever side the label takes.
    expect(place.flipped ? place.left + place.width - 8 : place.left + 8).toBeCloseTo(markers[index]!.x)
    for (const other of places.slice(0, index)) {
      if (other.lane === place.lane) expect(other.left + other.width <= place.left || place.left + place.width <= other.left).toBe(true)
    }
  })
  expect(placeMarkers([{ x: 10, label: 60 }, { x: 200, label: 60 }], width).map(({ lane }) => lane)).toEqual([0, 0])
})
