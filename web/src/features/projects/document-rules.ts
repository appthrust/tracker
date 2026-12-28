// Pure project document rules: kinds, limits, search, what an edit actually
// changed, and what happens to a draft when someone else saved meanwhile.
import type { CreateDocumentInput, DocumentKind, ProjectDocument, ProjectDocumentSummary } from '../../api/tracker'

export const DOCUMENT_TITLE_MAX = 160
export const DOCUMENT_BODY_MAX_BYTES = 65_536
export const DOCUMENT_KINDS: readonly DocumentKind[] = ['design', 'decision', 'note']
/** The document id in the URL of the page that writes a new one; never a stored id. */
export const NEW_DOCUMENT = 'new'

/** What a person edits. `kind` is null until a new document's author picks one. */
export type DocumentDraft = { title: string; kind: DocumentKind | null; body: string }
export type DocumentField = keyof DocumentDraft
export const EMPTY_DOCUMENT: DocumentDraft = { title: '', kind: null, body: '' }

/** The editable part, with the line endings a textarea reports, so opening a document is never an edit. */
export function draftOf({ title, kind, body }: ProjectDocument): DocumentDraft {
  return { title, kind, body: body.replace(/\r\n?/g, '\n') }
}

/** The fields whose saved value would differ; the server trims titles. */
export function changedFields(from: DocumentDraft, to: DocumentDraft): DocumentField[] {
  const fields: DocumentField[] = []
  if (from.title.trim() !== to.title.trim()) fields.push('title')
  if (from.kind !== to.kind) fields.push('kind')
  if (from.body !== to.body) fields.push('body')
  return fields
}

/** Only the fields that `to` changes. */
export function documentChanges(from: DocumentDraft, to: DocumentDraft): Partial<CreateDocumentInput> {
  const input: Partial<CreateDocumentInput> = {}
  for (const field of changedFields(from, to)) {
    if (field === 'title') input.title = to.title.trim()
    else if (field === 'body') input.body = to.body
    else if (to.kind) input.kind = to.kind
  }
  return input
}

/**
 * `draft`, started from `base`, moved onto `latest`. Fields the person left
 * alone take the latest value and the ones they changed keep theirs. `clashes`
 * names the fields both sides changed differently: saving the result replaces
 * the latest value of those, so a person has to choose it.
 */
export function rebaseDraft(base: DocumentDraft, latest: DocumentDraft, draft: DocumentDraft): { draft: DocumentDraft; clashes: DocumentField[] } {
  const mine = changedFields(base, draft)
  const theirs = changedFields(base, latest)
  const different = changedFields(latest, draft)
  return {
    draft: {
      title: mine.includes('title') ? draft.title : latest.title,
      kind: mine.includes('kind') ? draft.kind : latest.kind,
      body: mine.includes('body') ? draft.body : latest.body,
    },
    clashes: mine.filter((field) => theirs.includes(field) && different.includes(field)),
  }
}

/** The body's size in bytes when it is over the limit, else undefined. */
export function oversizedBody(body: string): number | undefined {
  // A UTF-16 unit takes at most 3 bytes, so ordinary documents are never encoded.
  if (body.length * 3 <= DOCUMENT_BODY_MAX_BYTES) return undefined
  const size = new TextEncoder().encode(body).length
  return size > DOCUMENT_BODY_MAX_BYTES ? size : undefined
}

export type DocumentFilter = { kind: DocumentKind | 'all'; query: string }
export const NO_DOCUMENT_FILTER: DocumentFilter = { kind: 'all', query: '' }

/** Lists carry no bodies, so words are looked up in the title and the people. */
export function matchesDocument({ title, kind, author, editor }: ProjectDocumentSummary, filter: DocumentFilter): boolean {
  if (filter.kind !== 'all' && kind !== filter.kind) return false
  const needle = filter.query.trim().toLowerCase()
  return !needle || [title, author.name, editor.name].some((text) => text.toLowerCase().includes(needle))
}

export type RevisionEvent = 'created' | 'archived' | 'unarchived' | 'renamed'

/** What a revision did besides changing the text; undefined when only the text or kind changed, or `previous` is not loaded. */
export function revisionEvent(revision: ProjectDocumentSummary, previous: ProjectDocumentSummary | undefined): RevisionEvent | undefined {
  if (revision.revision === 1) return 'created'
  if (!previous) return undefined
  if (revision.archived !== previous.archived) return revision.archived ? 'archived' : 'unarchived'
  return revision.title !== previous.title ? 'renamed' : undefined
}
