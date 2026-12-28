// Writing a new document or editing one. The draft is measured against the
// version it was started from (`base`), never against whatever the cache holds
// now: a newer version saved by someone else is shown next to the draft, and
// only the person's choice moves the draft onto it or discards it. Leaving
// with unsaved text asks first, inside the app and in the browser.
import { useBlocker, type ShouldBlockFn } from '@tanstack/react-router'
import { ArchiveRestore } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import { useDocumentMutations } from '../../api/project-planning'
import { isTrackerError, type CreateDocumentInput, type Project, type ProjectDocument } from '../../api/tracker'
import type { MessageId } from '../../copy'
import { useText } from '../../i18n'
import { ActionError, Button, cn, Dialog, Field, Markdown, Notice, showToast, TextArea, TextInput } from '../../ui'
import { MOD_KEY } from '../ui-state'
import { DocumentsFrame, isConflict, KIND_LOOK, KindLabel } from './document-parts'
import { changedFields, DOCUMENT_BODY_MAX_BYTES, DOCUMENT_KINDS, DOCUMENT_TITLE_MAX, documentChanges, draftOf, EMPTY_DOCUMENT, oversizedBody, rebaseDraft, type DocumentDraft, type DocumentField } from './document-rules'

const FIELD_TEXT: Record<DocumentField, MessageId> = { title: 'tracker.issue.title', kind: 'tracker.doc.kind', body: 'tracker.doc.body' }

const leavesPage: ShouldBlockFn = ({ current, next }) => current.pathname !== next.pathname

type LeaveGuard = { blocked: boolean; stay: () => void; /** Continues the navigation that was held back; false when there is none. */ leave: () => boolean }

/** Holds back navigation, Back and closing the tab while `dirty`. */
function useLeaveGuard(dirty: boolean): LeaveGuard {
  const blocker = useBlocker({ shouldBlockFn: leavesPage, enableBeforeUnload: dirty, disabled: !dirty, withResolver: true })
  return {
    blocked: blocker.status === 'blocked',
    stay: () => blocker.reset?.(),
    leave: () => {
      if (blocker.status !== 'blocked') return false
      blocker.proceed()
      return true
    },
  }
}

/**
 * `latest`: the current saved version, kept fresh by the page; absent for a new
 * document. `onRefused` re-reads the document and its project after the server
 * refused a write, and returns the document as it is now.
 */
export function DocumentEditor({
  project,
  latest,
  onRefused,
  onSaved,
  onCancel,
}: {
  project: Project
  latest?: ProjectDocument
  onRefused: () => Promise<ProjectDocument | undefined>
  onSaved: (document: ProjectDocument) => void
  onCancel: () => void
}) {
  const { t, locale } = useText()
  const { create, update } = useDocumentMutations(project.id)
  const { update: unarchive } = useDocumentMutations(project.id)
  const saving = latest ? update : create
  const [base, setBase] = useState(() => ({ revision: latest?.revision ?? 0, content: latest ? draftOf(latest) : EMPTY_DOCUMENT }))
  const [draft, setDraft] = useState<DocumentDraft>(base.content)
  const [preview, setPreview] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const id = useId()
  const titleInput = useRef<HTMLInputElement>(null)
  const firstKind = useRef<HTMLInputElement>(null)
  const bodyInput = useRef<HTMLTextAreaElement>(null)
  const conflictPanel = useRef<HTMLDivElement>(null)
  const focusConflict = useRef(false)
  const pendingCreate = useRef<{ input: CreateDocumentInput; key: string } | null>(null)

  const saved = useMemo(() => (latest ? draftOf(latest) : EMPTY_DOCUMENT), [latest])
  // Archiving and restoring also make a version; only different content puts the draft behind.
  const behind = latest !== undefined && latest.revision > base.revision && changedFields(base.content, saved).length > 0
  const edits = changedFields(base.content, draft)
  const unsaved = changedFields(saved, draft)
  // A kind alone is no work to lose. An edit that equals the saved version is already safe.
  const dirty = latest ? edits.length > 0 && unsaved.length > 0 : edits.some((field) => field !== 'kind')
  const conflict = behind && unsaved.length > 0 && !saving.isPending
  const rebased = conflict ? rebaseDraft(base.content, saved, draft) : undefined
  const guard = useLeaveGuard(dirty)

  // What a finished request needs to know about now, not about when it was sent.
  const live = useRef({ draft, guard })
  useEffect(() => {
    live.current = { draft, guard }
  })
  useEffect(() => {
    if (!conflict || !focusConflict.current) return
    focusConflict.current = false
    conflictPanel.current?.focus()
  }, [conflict])

  const trimmed = draft.title.trim()
  const titleTooLong = Array.from(trimmed).length > DOCUMENT_TITLE_MAX
  const titleError = titleTooLong ? t('tracker.form.tooLong', { max: DOCUMENT_TITLE_MAX }) : submitted && !trimmed ? t('tracker.form.required') : undefined
  const kindError = submitted && !draft.kind
  const size = oversizedBody(draft.body)
  const bodyError = size !== undefined ? t('tracker.project.tooLong', { size, max: DOCUMENT_BODY_MAX_BYTES }) : submitted && !draft.body.trim() ? t('tracker.form.required') : undefined
  const readOnly = saving.isPending || project.archived
  const archivedMeanwhile = latest?.archived === true
  const edit = (change: Partial<DocumentDraft>) => setDraft((current) => ({ ...current, ...change }))

  const showBody = () => {
    flushSync(() => setPreview(false))
    bodyInput.current?.focus()
  }

  const finish = (document: ProjectDocument) => {
    showToast({ tone: 'success', title: latest ? t('tracker.doc.saved', { number: document.revision }) : t('tracker.doc.created', { title: document.title }) })
    // The person already chose where to go while the save was on its way.
    if (!live.current.guard.leave()) onSaved(document)
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (readOnly || archivedMeanwhile) return
    setSubmitted(true)
    if (conflict) return conflictPanel.current?.focus()
    if (!trimmed || titleTooLong) return titleInput.current?.focus()
    if (!draft.kind) return firstKind.current?.focus()
    if (!draft.body.trim() || size !== undefined) return showBody()
    if (!latest) {
      // Reuse the key if an identical save lost its response. Editing the
      // draft or receiving a final rejection starts a different request.
      const input = { title: trimmed, kind: draft.kind, body: draft.body }
      if (!pendingCreate.current || changedFields(pendingCreate.current.input, input).length > 0) {
        pendingCreate.current = { input, key: crypto.randomUUID() }
      }
      return create.mutate(pendingCreate.current, {
        onSuccess: finish,
        onError: (error) => {
          if (isTrackerError(error) && !error.transient) pendingCreate.current = null
          if (isConflict(error)) void onRefused()
        },
      })
    }
    if (unsaved.length === 0) return onCancel()
    // Not behind: `latest` has exactly the content this draft started from.
    const expectedRevision = latest.revision
    update.mutate(
      { id: latest.id, input: { expectedRevision, ...documentChanges(saved, draft) } },
      {
        onSuccess: finish,
        onError: async (error) => {
          if (!isConflict(error)) return
          focusConflict.current = true
          const now = await onRefused()
          // An earlier attempt whose answer got lost had already saved this very text.
          if (now && now.revision > expectedRevision && !now.archived && changedFields(draftOf(now), live.current.draft).length === 0) finish(now)
        },
      }
    )
  }

  const continueDraft = () => {
    if (!latest || !rebased) return
    setBase({ revision: latest.revision, content: saved })
    setDraft(rebased.draft)
    saving.reset()
    showBody()
  }

  const cancel = () => (dirty ? setDiscarding(true) : onCancel())
  const saveOnShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return
    event.preventDefault()
    event.currentTarget.form?.requestSubmit()
  }

  return (
    <DocumentsFrame
      project={project}
      title={t(latest ? 'tracker.doc.edit' : 'tracker.doc.new')}
      actions={
        <>
          <Button size="sm" onClick={cancel} disabled={saving.isPending}>
            {t('tracker.common.cancel')}
          </Button>
          <Button type="submit" form={id} tone="primary" size="sm" loading={saving.isPending} disabled={project.archived || archivedMeanwhile}>
            {t(latest ? 'tracker.common.save' : 'tracker.doc.create')}
          </Button>
        </>
      }
    >
      <form id={id} noValidate onSubmit={submit} className="space-y-5">
        {project.archived ? (
          <Notice tone="warning" title={t('tracker.project.archivedTitle')}>
            {t('tracker.doc.projectArchivedDraft')}
          </Notice>
        ) : latest && archivedMeanwhile ? (
          <>
            <Notice
              tone="warning"
              title={t('tracker.doc.archivedMeanwhileTitle', { name: latest.editor.name })}
              actions={
                <Button
                  size="sm"
                  icon={<ArchiveRestore />}
                  loading={unarchive.isPending}
                  onClick={() =>
                    unarchive.mutate(
                      { id: latest.id, input: { expectedRevision: latest.revision, archived: false } },
                      {
                        onSuccess: () => saving.reset(),
                        onError: (error) => {
                          if (isConflict(error)) void onRefused()
                        },
                      }
                    )
                  }
                >
                  {t('tracker.doc.unarchive')}
                </Button>
              }
            >
              {t('tracker.doc.archivedMeanwhileBody')}
            </Notice>
            {unarchive.error ? <ActionError error={unarchive.error} /> : null}
          </>
        ) : latest && rebased ? (
          <div ref={conflictPanel} id="document-conflict" tabIndex={-1} className="scroll-mt-4 rounded-lg">
            <Notice
              tone="warning"
              title={t('tracker.doc.conflictTitle', { name: latest.editor.name })}
              actions={
                <>
                  <Button size="sm" tone="primary" onClick={continueDraft}>
                    {t('tracker.doc.continueDraft')}
                  </Button>
                  <Button size="sm" onClick={cancel}>
                    {t('tracker.doc.discardDraft')}
                  </Button>
                </>
              }
            >
              <p>
                {rebased.clashes.length > 0
                  ? t('tracker.doc.conflictClash', { fields: new Intl.ListFormat(locale, { type: 'conjunction' }).format(rebased.clashes.map((field) => t(FIELD_TEXT[field]))) })
                  : t('tracker.doc.conflictMerge')}
              </p>
              <details open className="mt-3">
                <summary className="min-h-10 cursor-pointer content-center rounded font-medium md:min-h-8">{t('tracker.doc.theirVersion', { number: latest.revision })}</summary>
                <div className="mt-1 space-y-2 rounded-md border border-line bg-white p-3 text-stone-800">
                  <p className="font-medium break-words">{latest.title}</p>
                  <KindLabel kind={latest.kind} />
                  {/* The source rather than the rendered text, so parts of it can be copied into the draft. */}
                  <TextArea readOnly aria-label={t('tracker.doc.theirVersion', { number: latest.revision })} rows={10} value={saved.body} className="font-mono text-[13px]" />
                </div>
              </details>
            </Notice>
          </div>
        ) : saving.error ? (
          <ActionError error={saving.error} />
        ) : null}

        <Field id="document-title" label={t('tracker.issue.title')} required error={titleError}>
          <TextInput
            ref={titleInput}
            id="document-title"
            autoFocus={!latest}
            autoComplete="off"
            required
            value={draft.title}
            readOnly={readOnly}
            invalid={Boolean(titleError)}
            onChange={(event) => edit({ title: event.target.value })}
          />
        </Field>

        <fieldset aria-describedby={kindError ? `${id}-kind-error` : undefined}>
          <legend className="flex items-center gap-2 text-sm font-medium text-stone-800">
            {t('tracker.doc.kind')}
            <span className="rounded bg-stone-100 px-1.5 py-px text-[11px] font-medium text-stone-500">{t('tracker.common.required')}</span>
          </legend>
          <div className="mt-1.5 grid gap-2 sm:grid-cols-3">
            {DOCUMENT_KINDS.map((kind, index) => {
              const { Icon, name, hint } = KIND_LOOK[kind]
              return (
                <label
                  key={kind}
                  className={cn('flex min-h-11 cursor-pointer items-start gap-2 rounded-md border px-3 py-2 text-sm', draft.kind === kind ? 'border-accent bg-accent-soft' : 'border-stone-300 bg-white hover:border-stone-400')}
                >
                  <input
                    ref={index === 0 ? firstKind : undefined}
                    id={`document-kind-${kind}`}
                    type="radio"
                    name={`${id}-kind`}
                    value={kind}
                    required
                    checked={draft.kind === kind}
                    disabled={readOnly}
                    aria-describedby={`document-kind-${kind}-hint`}
                    onChange={() => edit({ kind })}
                    className="mt-1 accent-[var(--color-accent)]"
                  />
                  <span className="min-w-0">
                    <span className="flex items-center gap-1 font-medium text-stone-900">
                      <Icon aria-hidden className="size-4 text-stone-500" />
                      {t(name)}
                    </span>
                    <span id={`document-kind-${kind}-hint`} className="block text-xs text-stone-600">
                      {t(hint)}
                    </span>
                  </span>
                </label>
              )
            })}
          </div>
          {kindError ? (
            <p id={`${id}-kind-error`} className="mt-1.5 text-xs text-bad-ink">
              {t('tracker.doc.kindRequired')}
            </p>
          ) : null}
        </fieldset>

        <Field
          id="document-body"
          label={t('tracker.doc.body')}
          required
          hint={t('tracker.doc.bodyHint', { key: MOD_KEY })}
          error={bodyError}
          aside={
            <span role="group" aria-label={t('tracker.doc.bodyView')} className="inline-flex items-center gap-0.5 rounded-md bg-stone-100 p-0.5">
              {[false, true].map((value) => (
                <button
                  key={String(value)}
                  type="button"
                  aria-pressed={preview === value}
                  onClick={() => setPreview(value)}
                  className={cn('h-9 rounded px-2.5 focus-visible:-outline-offset-2 md:h-7', preview === value ? 'bg-white font-medium text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900')}
                >
                  {t(value ? 'tracker.doc.preview' : 'tracker.doc.write')}
                </button>
              ))}
            </span>
          }
        >
          {/* Only hidden while previewing, so undo, caret and scroll position survive. */}
          <div hidden={preview}>
            <TextArea
              ref={bodyInput}
              id="document-body"
              autoFocus={Boolean(latest)}
              required
              rows={22}
              value={draft.body}
              readOnly={readOnly}
              placeholder={t('tracker.doc.bodyPlaceholder')}
              invalid={Boolean(bodyError)}
              onChange={(event) => edit({ body: event.target.value })}
              onKeyDown={saveOnShortcut}
              className="font-mono text-[13px]"
            />
          </div>
          {preview ? (
            <div id="document-preview" role="region" aria-label={t('tracker.doc.preview')} className="min-h-60 rounded-md border border-line bg-white px-4 py-4">
              {draft.body.trim() ? <Markdown source={draft.body} className="max-w-prose" /> : <p className="text-sm text-stone-500">{t('tracker.doc.previewEmpty')}</p>}
            </div>
          ) : null}
        </Field>
      </form>
      <DiscardDialog
        open={guard.blocked || discarding}
        onKeep={() => {
          setDiscarding(false)
          guard.stay()
        }}
        onDiscard={() => {
          if (!guard.leave()) onCancel()
        }}
      />
    </DocumentsFrame>
  )
}

function DiscardDialog({ open, onKeep, onDiscard }: { open: boolean; onKeep: () => void; onDiscard: () => void }) {
  const { t } = useText()
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onKeep()
      }}
      title={t('tracker.doc.leaveTitle')}
      description={t('tracker.doc.leaveBody')}
      footer={
        <>
          <Button onClick={onKeep}>{t('tracker.doc.keepEditing')}</Button>
          <Button tone="danger" onClick={onDiscard}>
            {t('tracker.doc.discard')}
          </Button>
        </>
      }
    />
  )
}
