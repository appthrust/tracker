import { expect, test } from 'bun:test'
import { parseFilterParam } from '../../routes/paths'
import { searchHref } from './search'

test('an identifier of this workspace opens the issue, in any case and whatever the scope', () => {
  expect(searchHref('APT-123', 'APT', null)).toBe('/issues/APT-123')
  expect(searchHref('  apt-123 ', 'APT', 'none')).toBe('/issues/APT-123')
})

test('words, and identifier look-alikes, filter the list within the project scope', () => {
  for (const q of ['UTF-8', 'APT-123 regression', 'login & logout']) {
    const { pathname, searchParams } = new URL(searchHref(q, 'APT', 'none'), 'http://tracker.test')
    expect(pathname, q).toBe('/issues')
    expect(searchParams.get('project'), q).toBe('none')
    expect(parseFilterParam(searchParams.get('filter') ?? undefined), q).toEqual({ q })
  }
})

test('nothing typed opens the whole list', () => {
  expect(searchHref('  ', 'APT', null)).toBe('/issues')
})
