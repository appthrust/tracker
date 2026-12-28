// A document's saved versions: the paged list, and reading one of them.
// Restoring saves an old version's content again as a new version, guarded by
// the version the person was looking at; nothing in the history changes.
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { documentHistoryQuery, documentRevisionQuery, useDocumentMutations } from '../../api/project-planning'
import type { CreateDocumentInput, ProjectDocument } from '../../api/tracker'
import type { MessageId } from '../../copy'
import { useText } from '../../i18n'
import { ActionError, Badge, Button, cn, ConfirmDialog, Dialog, Loading, LoadFailed, Markdown, Notice, showToast } from '../../ui'
import { Attribution, isConflict, KindLabel } from './document-parts'
import { documentChanges, draftOf, revisionEvent, type RevisionEvent } from './document-rules'

const EVENT_TEXT: Record<RevisionEvent, MessageId> = {
  created: 'tracker.doc.eventCreated',
  archived: 'tracker.doc.eventArchived',
  unarchived: 'tracker.doc.eventUnarchived',
  renamed: 'tracker.doc.eventRenamed',
}

/** `onSelect` gets null for the current version. */
export function DocumentHistoryDialog({ document, viewing, onSelect, onClose }: { document: ProjectDocument; viewing: number | null; onSelect: (revision: number | null) => void; onClose: () => void }) {
  const { t } = useText()
  const query = useInfiniteQuery(documentHistoryQuery(document.projectId, document.id))
  const revisions = query.data?.pages.flatMap((page) => page.items)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title={t('tracker.doc.history')}
      description={t('tracker.doc.historyLead')}
    >
      {!revisions ? (
        query.isError ? (
          <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <Loading />
        )
      ) : (
        <div aria-busy={query.isFetching || undefined}>
          <ol id="document-history" className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-line">
            {revisions.map((revision, index) => {
              const event = revisionEvent(revision, revisions[index + 1])
              const current = revision.revision === document.revision
              const selected = revision.revision === (viewing ?? document.revision)
              return (
                <li key={revision.revision}>
                  <button
                    type="button"
                    data-revision={revision.revision}
                    aria-current={selected || undefined}
                    onClick={() => onSelect(current ? null : revision.revision)}
                    className={cn('flex min-h-11 w-full flex-col items-start gap-1 px-3 py-2.5 text-left focus-visible:-outline-offset-2', selected ? 'bg-accent-soft' : 'hover:bg-stone-50')}
                  >
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-sm font-medium text-stone-900 tabular-nums">{t('tracker.doc.version', { number: revision.revision })}</span>
                      {current ? <Badge tone="accent">{t('tracker.doc.currentVersion')}</Badge> : null}
                      {event ? <span className="text-xs text-stone-600">{t(EVENT_TEXT[event])}</span> : null}
                    </span>
                    {revision.title !== document.title || event === 'renamed' ? <span className="max-w-full text-[13px] break-words text-stone-700">{revision.title}</span> : null}
                    <Attribution actor={revision.editor} at={revision.updatedAt} />
                  </button>
                </li>
              )
            })}
          </ol>
          {query.isError ? <ActionError error={query.error} className="mt-3" /> : null}
          {query.hasNextPage ? (
            <Button size="sm" loading={query.isFetchingNextPage} disabled={query.isFetching} onClick={() => void query.fetchNextPage()} className="mt-3">
              {t('tracker.common.loadMore')}
            </Button>
          ) : null}
        </div>
      )}
    </Dialog>
  )
}

/** What a person agreed to restore: these changes, onto the version current when they were asked. */
type Restore = { expectedRevision: number; changes: Partial<CreateDocumentInput> }

/** An earlier version of `document` (the current one), read-only. */
export function DocumentVersion({ document, revision, archivedProject, onSelect, onRefused }: { document: ProjectDocument; revision: number; archivedProject: boolean; onSelect: (revision: number | null) => void; onRefused: () => Promise<unknown> }) {
  const { t } = useText()
  const query = useQuery(documentRevisionQuery(document.projectId, document.id, revision))
  const { update } = useDocumentMutations(document.projectId)
  const [restore, setRestore] = useState<Restore | null>(null)
  const [refused, setRefused] = useState(false)
  const banner = useRef<HTMLDivElement>(null)
  const version = query.data
  const changes = useMemo(() => (version ? documentChanges(draftOf(document), draftOf(version)) : undefined), [document, version])
  // The person chose this version from a dialog or the buttons in the banner, wherever the page was scrolled to.
  useEffect(() => banner.current?.scrollIntoView({ block: 'nearest' }), [revision])

  const confirm = () => {
    if (!restore) return
    update.mutate(
      { id: document.id, input: { expectedRevision: restore.expectedRevision, ...restore.changes } },
      {
        onSuccess: (saved) => {
          showToast({ tone: 'success', title: t('tracker.doc.saved', { number: saved.revision }) })
          onSelect(null)
        },
        onError: (error) => {
          if (!isConflict(error)) return
          // Asking again must be about the document as it is now.
          setRestore(null)
          setRefused(true)
          void onRefused()
        },
      }
    )
  }

  return (
    <>
      <div ref={banner} className="mb-6 scroll-mt-6 space-y-3">
        <Notice
          title={t('tracker.doc.viewingVersion', { number: revision, current: document.revision })}
          actions={
            <>
              {changes && Object.keys(changes).length > 0 && !document.archived && !archivedProject ? (
                <Button
                  size="sm"
                  icon={<RotateCcw />}
                  onClick={() => {
                    update.reset()
                    setRefused(false)
                    setRestore({ expectedRevision: document.revision, changes })
                  }}
                >
                  {t('tracker.doc.restoreVersion')}
                </Button>
              ) : null}
              <Button size="sm" icon={<ChevronLeft />} disabled={revision <= 1} onClick={() => onSelect(revision - 1)}>
                {t('tracker.doc.older')}
              </Button>
              <Button size="sm" icon={<ChevronRight />} disabled={revision + 1 >= document.revision} onClick={() => onSelect(revision + 1)}>
                {t('tracker.doc.newer')}
              </Button>
              <Button size="sm" tone="ghost" onClick={() => onSelect(null)}>
                {t('tracker.doc.backToCurrent')}
              </Button>
            </>
          }
        >
          {changes && Object.keys(changes).length === 0 ? t('tracker.doc.sameAsCurrent') : null}
        </Notice>
        {refused ? <DocumentRefused /> : null}
      </div>
      {version ? (
        <DocumentArticle document={version} version />
      ) : query.isError ? (
        <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <Loading />
      )}
      <ConfirmDialog
        open={restore !== null}
        onOpenChange={(open) => {
          if (!open) setRestore(null)
        }}
        title={t('tracker.doc.restoreVersionTitle', { number: revision })}
        body={t('tracker.doc.restoreVersionBody')}
        confirmLabel={t('tracker.doc.restoreVersion')}
        pending={update.isPending}
        error={update.error}
        onConfirm={confirm}
      />
    </>
  )
}

/** The document changed under an archive or restore, so nothing was done. */
export function DocumentRefused() {
  const { t } = useText()
  return (
    <Notice tone="warning" title={t('tracker.doc.changedTitle')}>
      {t('tracker.doc.changedBody')}
    </Notice>
  )
}

const focusNode = (node: HTMLElement | null) => node?.focus()

/** A document's title, attribution and text. `version`: an earlier one, attributed only to who saved it. */
export function DocumentArticle({ document, version = false, focusTitle = false }: { document: ProjectDocument; version?: boolean; focusTitle?: boolean }) {
  const { t } = useText()
  return (
    <article id="document-content" data-revision={document.revision} className="min-w-0">
      <header className="mb-6 border-b border-line pb-4">
        <span className="flex items-center gap-2">
          <KindLabel kind={document.kind} />
          {document.archived ? <Badge>{t('tracker.project.archived')}</Badge> : null}
        </span>
        <h1 ref={focusTitle ? focusNode : undefined} tabIndex={-1} className="mt-1.5 rounded text-2xl leading-snug font-semibold tracking-tight break-words text-stone-900">
          {document.title}
        </h1>
        <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5">
          <Attribution label={t(version ? 'tracker.doc.savedBy' : 'tracker.doc.lastEdited')} actor={document.editor} at={document.updatedAt} exact />
          {version ? null : <Attribution label={t('tracker.property.created')} actor={document.author} at={document.createdAt} exact />}
          <span className="text-xs text-stone-500 tabular-nums">{t('tracker.doc.version', { number: document.revision })}</span>
        </div>
      </header>
      <Markdown source={document.body} className="max-w-prose" />
    </article>
  )
}
