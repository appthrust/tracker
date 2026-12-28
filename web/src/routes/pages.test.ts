import { describe, expect, test } from 'bun:test'
import { legacyListTarget, listHref, paths } from './paths'

function openRoot(query: string) {
  return legacyListTarget(Object.fromEntries(new URLSearchParams(query)))
}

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
