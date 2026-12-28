import { describe, expect, test } from 'bun:test'
import { legacyListTarget, listHref, paths, validatePortfolioSearch } from './paths'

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
