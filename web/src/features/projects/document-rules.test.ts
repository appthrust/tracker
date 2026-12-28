import { expect, test } from 'bun:test'
import type { ProjectDocument } from '../../api/tracker'
import { changedFields, DOCUMENT_BODY_MAX_BYTES, documentChanges, draftOf, matchesDocument, NO_DOCUMENT_FILTER, oversizedBody, rebaseDraft, revisionEvent, type DocumentDraft } from './document-rules'

const alex = { sub: 'u1', name: 'Alex Chen', kind: 'person' } as const
const sam = { sub: 'u2', name: 'Sam Rivera', kind: 'person' } as const
const doc: ProjectDocument = {
  id: 'd1',
  projectId: 'p1',
  title: 'Sign-in',
  kind: 'design',
  body: 'One\r\nTwo',
  revision: 2,
  archived: false,
  createdAt: '2027-01-01T00:00:00Z',
  updatedAt: '2027-01-02T00:00:00Z',
  author: alex,
  editor: sam,
}
const base: DocumentDraft = { title: 'Sign-in', kind: 'design', body: 'One\nTwo' }

test('opening a document is no edit, and an edit sends only what changed', () => {
  expect(changedFields(draftOf(doc), base)).toEqual([])
  expect(documentChanges(base, { ...base, title: ' Sign-in ' })).toEqual({})
  expect(documentChanges(base, { ...base, title: ' Sign-in flow ', kind: 'decision' })).toEqual({ title: 'Sign-in flow', kind: 'decision' })
  expect(documentChanges(base, { ...base, body: 'One\nTwo ' })).toEqual({ body: 'One\nTwo ' })
})

test('edits to different fields combine without a clash', () => {
  const latest = { ...base, title: 'Sign-in and sign-out', kind: 'decision' as const }
  const draft = { ...base, body: 'Mine' }
  expect(rebaseDraft(base, latest, draft)).toEqual({ draft: { ...latest, body: 'Mine' }, clashes: [] })
})

test('a field both sides changed keeps the draft and is reported', () => {
  const latest = { title: 'Theirs', kind: 'note' as const, body: 'Theirs' }
  const draft = { title: 'Mine', kind: 'design' as const, body: 'Mine' }
  expect(rebaseDraft(base, latest, draft)).toEqual({ draft: { title: 'Mine', kind: 'note', body: 'Mine' }, clashes: ['title', 'body'] })
})

test('the same change on both sides is no clash', () => {
  const same = { ...base, body: 'Same' }
  expect(rebaseDraft(base, same, same)).toEqual({ draft: same, clashes: [] })
})

test('the body limit counts UTF-8 bytes', () => {
  expect(oversizedBody('a'.repeat(DOCUMENT_BODY_MAX_BYTES))).toBeUndefined()
  expect(oversizedBody('a'.repeat(DOCUMENT_BODY_MAX_BYTES + 1))).toBe(DOCUMENT_BODY_MAX_BYTES + 1)
  expect(oversizedBody('設'.repeat(21_846))).toBe(65_538)
})

test('documents are found by title, author or last editor within a kind', () => {
  for (const query of ['', ' SIGN ', 'alex', 'rivera']) expect(matchesDocument(doc, { ...NO_DOCUMENT_FILTER, query })).toBe(true)
  expect(matchesDocument(doc, { kind: 'design', query: 'billing' })).toBe(false)
  expect(matchesDocument(doc, { kind: 'note', query: 'sign' })).toBe(false)
})

test('history names a revision only from the one right before it', () => {
  const before = { ...doc, revision: 1 }
  expect(revisionEvent(before, undefined)).toBe('created')
  expect(revisionEvent(doc, undefined)).toBeUndefined()
  expect(revisionEvent(doc, before)).toBeUndefined()
  expect(revisionEvent({ ...doc, title: 'New' }, before)).toBe('renamed')
  expect(revisionEvent({ ...doc, archived: true }, before)).toBe('archived')
  expect(revisionEvent(doc, { ...before, archived: true })).toBe('unarchived')
})
