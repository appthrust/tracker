import { describe, expect, test } from 'bun:test'
import { legacyListTarget, listHref, paths, validatePortfolioSearch } from './paths'
import { teamNavigation } from './team-navigation'

test('switching team keeps the board presentation but not the old project, query or open issue', () => {
  const current = { filter: JSON.stringify({ team: ['a'], q: 'old' }), project: 'p', issue: 'APT-1', sort: 'priority', group: 'story' }
  const nav = teamNavigation(paths.board, current, 'list')
  const target = new URL(nav.href('b'), 'https://example.test')
  expect(target.pathname).toBe(paths.board)
  expect(Object.fromEntries(target.searchParams)).toEqual({ filter: '{"team":["b"]}', sort: 'priority', group: 'story' })
  expect(teamNavigation(paths.issues, { filter: '{"team":["a","b"]}' }, 'board').teamId).toBeUndefined()
  expect(teamNavigation(paths.view('shared'), current, 'board').href('b')).toBe(paths.team('b'))
})

test('team links keep sprint layout and timeline period, never borrowing an issue filter for the portfolio', () => {
  const sprint = teamNavigation(paths.currentSprint, { layout: 'list', filter: '{"team":["a"]}' }, 'board')
  const target = new URL(sprint.href('b'), 'https://example.test')
  expect(target.pathname).toBe(paths.currentSprint)
  expect(target.searchParams.get('layout')).toBe('list')
  expect(JSON.parse(target.searchParams.get('filter')!)).toEqual({ team: ['b'], sprint: ['active'] })
  const portfolio = teamNavigation(paths.timeline, { team: 'a', scale: 'week', date: '2026-12-01', health: 'none' }, 'list')
  expect(portfolio.href('b')).toBe('/projects/timeline?team=b&scale=week&date=2026-12-01')
  expect(portfolio.href('b', 'issues')).toStartWith('/issues?')
})

function openRoot(query: string) {
  return legacyListTarget(Object.fromEntries(new URLSearchParams(query)))
}

test('shared portfolio links preserve search, zoom and focus day without leaking list or panel state', () => {
  const terms = { q: '計画 & 1+2', phase: 'planned', team: 'none', health: 'at_risk', date: '2028-02-29', scale: 'week' } as const
  const url = new URL(`${paths.timeline}?${new URLSearchParams({ ...terms, issue: 'APT-10', filter: '{}' })}`, 'https://example.test')
  expect(validatePortfolioSearch(Object.fromEntries(url.searchParams))).toEqual(terms)
  for (const date of ['0000-01-01', '2026-13-01', '2026-00-14', '2027-02-29', '2026-04-31', '2026-2', 'bad']) {
    expect(validatePortfolioSearch({ date, scale: 'unknown', q: '公開' })).toEqual({ q: '公開' })
  }
})

describe('the root address', () => {
  test('is the home page when bare, or with parameters no list understands', () => {
    expect(openRoot('')).toBeUndefined()
    expect(openRoot('?utm_source=mail&filter=')).toBeUndefined()
  })

  test('older list links keep their whole state at /issues', () => {
    const filter = JSON.stringify({ type: ['bug'], q: 'a&b' })
    const query = new URLSearchParams({ filter, sort: 'priority', group: 'sprint', project: 'none', issue: 'APT-12' })
    expect(openRoot(`?${query}`)).toMatchObject({ to: '/issues', search: { filter, sort: 'priority', group: 'sprint', project: 'none', issue: 'APT-12' } })
  })

  test('unrelated parameters are dropped on the way to the list', () => {
    expect(openRoot('?utm_source=mail&issue=APT-12')?.search).toEqual({ issue: 'APT-12' })
  })

  test('a single parameter is enough, a cleared filter included', () => {
    for (const [key, value] of [['issue', 'APT-12'], ['project', 'none'], ['group', 'sprint'], ['filter', '{}']] as const) {
      expect(openRoot(`?${key}=${encodeURIComponent(value)}`), key).toMatchObject({ to: '/issues', search: { [key]: value } })
    }
  })

  test('the unfiltered list has its own address, so clearing its filters stays there', () => {
    expect(listHref(paths.issues, { filter: {}, project: null })).toBe('/issues')
  })
})
