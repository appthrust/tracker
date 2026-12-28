// A project's shared documents. `/projects/<id>/documents` is the library,
// `/documents/<id>` reads, edits and archives one, `/documents/new` writes one,
// and the project overview shows the latest few. A link only addresses a
// document: whoever opens it needs access to the project as always.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Archive, ArchiveRestore, ArrowRight, ChevronRight, FileText, History as HistoryIcon, Layers, Link2, Pencil, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { documentQuery, documentsQuery, useDocumentMutations } from '../../api/project-planning'
import { projectsQuery } from '../../api/queries'
import { isTrackerError, type Project, type ProjectDocumentSummary } from '../../api/tracker'
import { useText } from '../../i18n'
import { paths } from '../../routes/paths'
import { ActionError, Button, cn, ConfirmDialog, EmptyState, HrefLink, LinkButton, Loading, LoadFailed, Notice, Section, showToast, TextInput, useDocumentTitle } from '../../ui'
import { FILTER_INPUT_ID } from '../issues/filter-bar'
import { setUi } from '../ui-state'
import { DocumentEditor } from './document-editor'
import { DocumentArticle, DocumentHistoryDialog, DocumentRefused, DocumentVersion } from './document-history'
import { Attribution, DocumentsFrame, isConflict, KIND_LOOK, KindLabel } from './document-parts'
import { DOCUMENT_KINDS, matchesDocument, NEW_DOCUMENT, NO_DOCUMENT_FILTER, type DocumentFilter } from './document-rules'

/** Documents shown on the project overview. */
const RECENT_DOCUMENTS = 4

/** Mounted per project and document (the route keys it), so no draft or dialog carries over to another one. */
export function ProjectDocumentsPage({ projectId, documentId }: { projectId: string; documentId: string | undefined }) {
  const { t } = useText()
  const query = useQuery(projectsQuery)
  const found = query.data?.find((candidate) => candidate.id === projectId)
  // A project that disappears while someone writes must not take their draft with it; saving then says why it fails.
  const [known, setKnown] = useState(found)
  if (found && found !== known) setKnown(found)
  const project = found ?? known
  const scope = project?.id ?? null
  useEffect(() => setUi({ scope }), [scope])

  if (project) {
    if (documentId === undefined) return <DocumentLibrary project={project} />
    return documentId === NEW_DOCUMENT ? <NewDocumentPage project={project} /> : <DocumentPage project={project} documentId={documentId} />
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center border-b border-line bg-white px-4 sm:px-6">
        <HrefLink href={paths.projects} className="rounded text-[13px] text-stone-600 hover:text-stone-900 hover:underline">
          {t('tracker.project.sidebar')}
        </HrefLink>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
          {!query.data && query.isError ? (
            <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
          ) : !query.data || (query.isFetching && !query.isFetchedAfterMount) ? (
            // A cached list can predate the project; the first refresh decides.
            <Loading />
          ) : (
            <EmptyState heading="h1" icon={<Layers />} title={t('tracker.project.notFoundTitle')} body={t('tracker.project.notFoundBody')} action={<LinkButton href={paths.projects}>{t('tracker.project.sidebar')}</LinkButton>} />
          )}
        </div>
      </div>
    </div>
  )
}

function DocumentLibrary({ project }: { project: Project }) {
  const { t } = useText()
  const query = useQuery(documentsQuery(project.id))
  const [filter, setFilter] = useState(NO_DOCUMENT_FILTER)
  const narrow = (change: Partial<DocumentFilter>) => setFilter((current) => ({ ...current, ...change }))
  useDocumentTitle(`${t('tracker.nav.documents')} · ${project.name}`)

  const documents = query.data ?? []
  const active = documents.filter((document) => !document.archived)
  const shown = active.filter((document) => matchesDocument(document, filter))
  const archived = documents.filter((document) => document.archived && matchesDocument(document, filter))
  const create = project.archived ? undefined : (
    <LinkButton href={paths.document(project.id, NEW_DOCUMENT)} tone="primary" size="sm" icon={<Plus />} title={t('tracker.doc.new')}>
      <span className="max-sm:sr-only">{t('tracker.doc.new')}</span>
    </LinkButton>
  )

  return (
    <DocumentsFrame project={project} title={t('tracker.nav.documents')} library actions={create} busy={query.isFetching}>
      <div className="space-y-4">
        {project.archived ? <Notice title={t('tracker.project.archivedTitle')}>{t('tracker.doc.projectArchivedBody')}</Notice> : null}
        {!query.data ? (
          query.isError ? (
            <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
          ) : (
            <Loading />
          )
        ) : (
          <>
            {query.isError ? <ActionError error={query.error} /> : null}
            {documents.length === 0 ? (
              <EmptyState icon={<FileText />} title={t('tracker.doc.emptyTitle')} body={t(project.archived ? 'tracker.doc.emptyArchived' : 'tracker.doc.emptyBody')} action={create} />
            ) : (
              <>
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
                  <div className="sm:flex-1">
                    <TextInput
                      id={FILTER_INPUT_ID}
                      type="search"
                      aria-label={t('tracker.doc.search')}
                      placeholder={t('tracker.doc.search')}
                      value={filter.query}
                      onChange={(event) => narrow({ query: event.target.value })}
                    />
                  </div>
                  <div role="group" aria-label={t('tracker.doc.filterKind')} className="flex max-w-full items-center gap-0.5 self-start overflow-x-auto rounded-md bg-stone-100 p-0.5 sm:self-auto">
                    {(['all', ...DOCUMENT_KINDS] as const).map((kind) => (
                      <button
                        key={kind}
                        type="button"
                        aria-pressed={filter.kind === kind}
                        onClick={() => narrow({ kind })}
                        className={cn(
                          'h-9 shrink-0 rounded px-2.5 text-xs whitespace-nowrap focus-visible:-outline-offset-2 md:h-7',
                          filter.kind === kind ? 'bg-white font-medium text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
                        )}
                      >
                        {t(kind === 'all' ? 'tracker.project.filterAll' : KIND_LOOK[kind].name)}
                        {/* How many rows this kind would show with the search as it is. */}
                        <span className="ml-1.5 text-stone-500 tabular-nums">{active.filter((document) => matchesDocument(document, { ...filter, kind })).length}</span>
                      </button>
                    ))}
                  </div>
                </div>
                {active.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-stone-300 bg-white px-4 py-4 text-sm text-stone-500">{t('tracker.doc.allArchived')}</p>
                ) : shown.length === 0 ? (
                  <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-stone-300 bg-white px-4 py-4 text-sm text-stone-500">
                    <p>{t('tracker.doc.noneMatch')}</p>
                    <Button size="sm" onClick={() => setFilter(NO_DOCUMENT_FILTER)}>
                      {t('tracker.filter.clear')}
                    </Button>
                  </div>
                ) : (
                  <DocumentList documents={shown} />
                )}
                {archived.length > 0 ? (
                  <details className="group pt-2">
                    <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-1 rounded pr-2 text-xs font-medium text-stone-500 hover:text-stone-900 md:min-h-8 [&::-webkit-details-marker]:hidden">
                      <ChevronRight aria-hidden className="size-3.5 transition-transform group-open:rotate-90" />
                      {t('tracker.project.archivedCount', { count: archived.length })}
                    </summary>
                    <div className="mt-2">
                      <DocumentList documents={archived} />
                    </div>
                  </details>
                ) : null}
              </>
            )}
          </>
        )}
      </div>
    </DocumentsFrame>
  )
}

function DocumentList({ documents }: { documents: readonly ProjectDocumentSummary[] }) {
  return (
    <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-line bg-white">
      {documents.map((document) => (
        <li
          key={document.id}
          data-document-id={document.id}
          className={cn('relative flex flex-col gap-1.5 px-4 py-3 lg:grid lg:grid-cols-[minmax(0,1fr)_6rem_minmax(0,14rem)] lg:items-center lg:gap-4', document.archived ? 'bg-stone-50/60' : 'hover:bg-stone-50')}
        >
          {/* The link covers the whole row. */}
          <HrefLink href={paths.document(document.projectId, document.id)} className={cn('min-w-0 text-sm font-medium break-words after:absolute after:inset-0', document.archived ? 'text-stone-600' : 'text-stone-900')}>
            {document.title}
          </HrefLink>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 lg:contents">
            <KindLabel kind={document.kind} />
            <Attribution actor={document.editor} at={document.updatedAt} />
          </div>
        </li>
      ))}
    </ul>
  )
}

/** The project overview's short list of what was edited last. */
export function ProjectDocumentsSection({ projectId, archived }: { projectId: string; archived: boolean }) {
  const { t } = useText()
  const query = useQuery(documentsQuery(projectId))
  const documents = query.data
  const recent = documents?.filter((document) => !document.archived).slice(0, RECENT_DOCUMENTS) ?? []
  return (
    <Section
      title={t('tracker.nav.documents')}
      lead={t('tracker.doc.sectionLead')}
      actions={
        archived ? undefined : (
          <LinkButton size="sm" icon={<Plus />} href={paths.document(projectId, NEW_DOCUMENT)}>
            {t('tracker.doc.new')}
          </LinkButton>
        )
      }
    >
      {!documents ? (
        query.isError ? (
          <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <Loading />
        )
      ) : (
        <>
          {query.isError ? <ActionError error={query.error} className="mb-3" /> : null}
          {recent.length > 0 ? (
            <DocumentList documents={recent} />
          ) : (
            <p className="rounded-lg border border-dashed border-stone-300 bg-white px-4 py-4 text-sm text-stone-500">
              {t(documents.length > 0 ? 'tracker.doc.allArchived' : archived ? 'tracker.doc.emptyArchived' : 'tracker.doc.emptyBody')}
            </p>
          )}
          {documents.length > 0 ? (
            <HrefLink href={paths.documents(projectId)} className="mt-2 inline-flex min-h-10 items-center gap-1 rounded text-xs text-stone-600 hover:text-stone-900 hover:underline md:min-h-8">
              {t('tracker.doc.showAll', { count: documents.length })}
              <ArrowRight aria-hidden className="size-3.5 text-stone-400" />
            </HrefLink>
          ) : null}
        </>
      )}
    </Section>
  )
}

function NewDocumentPage({ project }: { project: Project }) {
  const { t } = useText()
  const navigate = useNavigate()
  const client = useQueryClient()
  // Archived while someone writes is the editor's case: it keeps the draft readable.
  const [closed] = useState(project.archived)
  useDocumentTitle(`${t('tracker.doc.new')} · ${project.name}`)
  // The editor has asked about unsaved text by now, so its own guard must not ask again.
  const go = (href: string) => void navigate({ to: href, replace: true, ignoreBlocker: true } as never)

  if (closed) {
    return (
      <DocumentsFrame project={project} title={t('tracker.doc.new')}>
        <EmptyState icon={<Archive />} title={t('tracker.project.archivedTitle')} body={t('tracker.doc.projectArchivedBody')} action={<LinkButton href={paths.documents(project.id)}>{t('tracker.nav.documents')}</LinkButton>} />
      </DocumentsFrame>
    )
  }
  return (
    <DocumentEditor
      project={project}
      onRefused={async () => {
        await client.invalidateQueries({ queryKey: projectsQuery.queryKey })
        return undefined
      }}
      onSaved={(document) => go(paths.document(project.id, document.id))}
      onCancel={() => go(paths.documents(project.id))}
    />
  )
}

function DocumentPage({ project, documentId }: { project: Project; documentId: string }) {
  const { t } = useText()
  const client = useQueryClient()
  const query = useQuery(documentQuery(project.id, documentId))
  const listed = useQuery(documentsQuery(project.id)).data?.find((candidate) => candidate.id === documentId)
  const { update } = useDocumentMutations(project.id)
  const [editing, setEditing] = useState(false)
  // Keyboard focus lands on the title once the editor or an earlier version closes.
  const [returned, setReturned] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  /** The earlier version on screen; null is the current one. */
  const [viewing, setViewing] = useState<number | null>(null)
  /** The version current when the person was asked about archiving. */
  const [archiving, setArchiving] = useState<number | null>(null)
  const [refused, setRefused] = useState(false)
  const { data: document, isFetching, refetch } = query
  useDocumentTitle(document ? `${document.title} · ${project.name}` : `${t('tracker.nav.documents')} · ${project.name}`)

  // Documents are not polled. The list is, and its version tells when someone
  // else has saved; each new one refreshes the text once.
  const newer = document && listed && listed.revision > document.revision ? listed.revision : null
  const refreshedFor = useRef<number | null>(null)
  useEffect(() => {
    if (newer === null || isFetching || refreshedFor.current === newer) return
    refreshedFor.current = newer
    void refetch()
  }, [newer, isFetching, refetch])

  if (!document) {
    const missing = isTrackerError(query.error) && (query.error.status === 404 || query.error.status === 400)
    return (
      <DocumentsFrame project={project} title={missing ? undefined : listed?.title} heading={false}>
        {missing ? (
          <EmptyState heading="h1" icon={<FileText />} title={t('tracker.doc.notFoundTitle')} body={t('tracker.doc.notFoundBody')} action={<LinkButton href={paths.documents(project.id)}>{t('tracker.nav.documents')}</LinkButton>} />
        ) : query.isError ? (
          <LoadFailed error={query.error} onRetry={() => void refetch()} />
        ) : (
          <Loading />
        )}
      </DocumentsFrame>
    )
  }

  const refreshAfterRefusal = async () => {
    const [fresh] = await Promise.all([refetch(), client.invalidateQueries({ queryKey: projectsQuery.queryKey })])
    return fresh.data
  }
  const setArchived = (archived: boolean, expectedRevision: number) => {
    setRefused(false)
    update.mutate(
      { id: document.id, input: { expectedRevision, archived } },
      {
        onSuccess: () => setArchiving(null),
        onError: (error) => {
          if (!isConflict(error)) return
          // Asking again must be about the document as it is now.
          setArchiving(null)
          setRefused(true)
          void refreshAfterRefusal()
        },
      }
    )
  }
  const copyLink = async () => {
    const url = `${location.origin}${paths.document(project.id, document.id)}`
    try {
      await navigator.clipboard.writeText(url)
      showToast({ tone: 'success', title: t('tracker.issue.linkCopied'), detail: t('tracker.doc.linkAccess') })
    } catch {
      showToast({ tone: 'error', title: t('tracker.common.actionFailed') })
    }
  }
  const select = (revision: number | null) => {
    setShowHistory(false)
    setViewing(revision)
    setReturned(revision === null && viewing !== null)
  }

  if (editing) {
    const close = () => {
      setEditing(false)
      setReturned(true)
    }
    return <DocumentEditor project={project} latest={document} onRefused={refreshAfterRefusal} onSaved={close} onCancel={close} />
  }

  const editable = !project.archived && !document.archived && viewing === null
  return (
    <DocumentsFrame
      project={project}
      title={document.title}
      heading={false}
      busy={isFetching}
      actions={
        <>
          <Button size="sm" tone="ghost" icon={<Link2 />} onClick={() => void copyLink()} title={t('tracker.issue.copyLink')}>
            <span className="max-lg:sr-only">{t('tracker.issue.copyLink')}</span>
          </Button>
          <Button size="sm" tone="ghost" icon={<HistoryIcon />} onClick={() => setShowHistory(true)} title={t('tracker.doc.history')}>
            <span className="max-lg:sr-only">{t('tracker.doc.history')}</span>
          </Button>
          {editable ? (
            <>
              <Button
                size="sm"
                tone="ghost"
                icon={<Archive />}
                onClick={() => {
                  update.reset()
                  setRefused(false)
                  setArchiving(document.revision)
                }}
                title={t('tracker.settings.archiveProject')}
              >
                <span className="max-lg:sr-only">{t('tracker.settings.archiveProject')}</span>
              </Button>
              <Button
                size="sm"
                tone="primary"
                icon={<Pencil />}
                onClick={() => {
                  update.reset()
                  setRefused(false)
                  setEditing(true)
                }}
              >
                {t('tracker.report.edit')}
              </Button>
            </>
          ) : null}
        </>
      }
    >
      {query.isError ? <ActionError error={query.error} className="mb-6" /> : null}
      {project.archived ? (
        <Notice className="mb-6" title={t('tracker.project.archivedTitle')}>
          {t('tracker.doc.projectArchivedBody')}
        </Notice>
      ) : document.archived ? (
        <Notice
          className="mb-6"
          title={t('tracker.doc.archivedTitle')}
          actions={
            <Button size="sm" icon={<ArchiveRestore />} loading={update.isPending} onClick={() => setArchived(false, document.revision)}>
              {t('tracker.doc.unarchive')}
            </Button>
          }
        >
          {t('tracker.doc.archivedBody')}
        </Notice>
      ) : null}
      {refused ? (
        <div className="mb-6">
          <DocumentRefused />
        </div>
      ) : update.error && archiving === null ? (
        <ActionError error={update.error} className="mb-6" />
      ) : null}

      {viewing === null ? (
        <DocumentArticle document={document} focusTitle={returned} />
      ) : (
        <DocumentVersion document={document} revision={viewing} archivedProject={project.archived} onSelect={select} onRefused={refreshAfterRefusal} />
      )}

      {showHistory ? <DocumentHistoryDialog document={document} viewing={viewing} onSelect={select} onClose={() => setShowHistory(false)} /> : null}
      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(open) => {
          if (!open) setArchiving(null)
        }}
        title={t('tracker.doc.archiveTitle', { title: document.title })}
        body={t('tracker.doc.archiveBody')}
        confirmLabel={t('tracker.settings.archiveProject')}
        pending={update.isPending}
        error={update.error}
        onConfirm={() => {
          if (archiving !== null) setArchived(true, archiving)
        }}
      />
    </DocumentsFrame>
  )
}
