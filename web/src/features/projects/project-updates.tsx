// A project's reports: what people last said about its health, the earlier
// ones, and posting a new one. Health is only ever what a report states —
// never derived from dates or issues — so a project nobody reported on has
// none. Reports cannot be edited; a later one corrects an earlier one.
import { useInfiniteQuery } from '@tanstack/react-query'
import { ChevronRight, CircleCheck, MessageSquarePlus, OctagonAlert, Pencil, TriangleAlert, type LucideIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { projectUpdatesQuery, usePostProjectUpdate } from '../../api/project-delivery'
import type { ProjectHealth, ProjectUpdate } from '../../api/tracker'
import type { MessageId } from '../../copy'
import { useText } from '../../i18n'
import { ActionError, Button, cn, Dialog, Field, formatDateTime, formatRelative, Loading, LoadFailed, Markdown, Notice, Section, showToast, TextArea } from '../../ui'
import { ActorAvatar, ActorName } from '../agents/actor'
import { MOD_KEY } from '../ui-state'
import { isHistoryBehind, PROJECT_HEALTHS, PROJECT_UPDATE_MAX_BYTES, type ProjectSummary } from './project-rules'

/** Health names; `none` is a project without any report. */
export const HEALTH_TEXT: Record<ProjectHealth | 'none', MessageId> = {
  on_track: 'tracker.project.healthOnTrack',
  at_risk: 'tracker.project.healthAtRisk',
  off_track: 'tracker.project.healthOffTrack',
  none: 'tracker.project.healthNone',
}

const HEALTH_LOOK: Record<ProjectHealth, { Icon: LucideIcon; tone: string }> = {
  on_track: { Icon: CircleCheck, tone: 'text-emerald-800' },
  at_risk: { Icon: TriangleAlert, tone: 'text-busy-ink' },
  off_track: { Icon: OctagonAlert, tone: 'text-bad-ink' },
}

/** Icon and word, so the state never rests on color alone. */
function HealthBadge({ health, className }: { health: ProjectHealth | null; className?: string }) {
  const { t } = useText()
  if (!health) return <span className={cn('text-xs text-stone-500', className)}>{t(HEALTH_TEXT.none)}</span>
  const { Icon, tone } = HEALTH_LOOK[health]
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 text-xs font-medium whitespace-nowrap', tone, className)}>
      <Icon aria-hidden className="size-3.5" />
      <span className="sr-only">{t('tracker.project.health')}: </span>
      {t(HEALTH_TEXT[health])}
    </span>
  )
}

/** The latest health with its age, because an old "on track" says little. */
export function HealthSummary({ project, className }: { project: ProjectSummary; className?: string }) {
  const { locale } = useText()
  return (
    <span className={cn('flex flex-wrap items-center gap-x-1.5', className)}>
      <HealthBadge health={project.health} />
      {project.health && project.lastUpdateAt ? (
        <time dateTime={project.lastUpdateAt} title={formatDateTime(project.lastUpdateAt, locale)} className="text-xs text-stone-500">
          {formatRelative(project.lastUpdateAt, locale)}
        </time>
      ) : null}
    </span>
  )
}

type Draft = { health: ProjectHealth | null; body: string }
const OpenUpdate = createContext<((id: string) => void) | null>(null)

/** Own the editor above filtered rows: a health change can remove its own row. */
export function UpdateComposer({ projects, children }: { projects: readonly ProjectSummary[]; children: ReactNode }) {
  const drafts = useRef(new Map<string, Draft>())
  const [editor, setEditor] = useState<{ id: string; initial?: Draft } | null>(null)
  const project = editor ? projects.find((item) => item.id === editor.id) : undefined
  return (
    <OpenUpdate.Provider value={(id) => setEditor({ id, initial: drafts.current.get(id) })}>
      {children}
      {project ? (
        <PostUpdateDialog
          key={project.id}
          project={project}
          initial={editor?.initial}
          onClose={(draft) => {
            if (draft && (draft.body || draft.health)) drafts.current.set(project.id, draft)
            else drafts.current.delete(project.id)
            setEditor(null)
          }}
        />
      ) : null}
    </OpenUpdate.Provider>
  )
}

export function HealthAction({ project, compact = false }: { project: ProjectSummary; compact?: boolean }) {
  const { t } = useText()
  const open = useContext(OpenUpdate)
  const status = compact ? <HealthBadge health={project.health} /> : <HealthSummary project={project} />
  if (project.archived || !open) return status
  const title = t('tracker.project.updateTitle', { name: project.name })
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={`${title} · ${t(HEALTH_TEXT[project.health ?? 'none'])}`}
      title={title}
      onClick={() => open(project.id)}
      className="relative inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-md border border-line bg-white px-2 py-1 text-left text-xs font-medium text-stone-600 hover:border-accent-line hover:bg-accent-soft hover:text-accent-strong md:min-h-7"
    >
      {project.health ? (
        <>
          {status}
          <Pencil aria-hidden className="size-3 shrink-0 text-stone-500" />
        </>
      ) : (
        <>
          <MessageSquarePlus aria-hidden className="size-3.5 shrink-0" />
          {t('tracker.project.postUpdate')}
        </>
      )}
    </button>
  )
}

function useUpdateHistory(project: ProjectSummary) {
  const query = useInfiniteQuery(projectUpdatesQuery(project.id))
  const { data, isFetching, refetch } = query
  const latest = data?.pages[0]?.items[0]

  // The history is not polled. The project list is, and its `lastUpdateAt`
  // tells when someone else has posted; each new value refreshes this once.
  const behind = data !== undefined && isHistoryBehind(latest?.createdAt ?? null, project.lastUpdateAt)
  const refreshedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!behind || isFetching || refreshedFor.current === project.lastUpdateAt) return
    refreshedFor.current = project.lastUpdateAt
    void refetch()
  }, [behind, isFetching, project.lastUpdateAt, refetch])
  return { query, latest, behind }
}

export function ProjectUpdates({ project }: { project: ProjectSummary }) {
  const { t } = useText()
  const open = useContext(OpenUpdate)
  const [showHistory, setShowHistory] = useState(false)
  const { query, latest, behind } = useUpdateHistory(project)
  const { data, isFetching, refetch } = query
  const loaded = data?.pages.reduce((count, page) => count + page.items.length, 0) ?? 0

  return (
    <Section
      title={t('tracker.project.latestUpdate')}
      actions={
        project.archived || !open ? undefined : (
          <Button size="sm" icon={<Pencil />} aria-haspopup="dialog" onClick={() => open(project.id)}>
            {t('tracker.project.postUpdate')}
          </Button>
        )
      }
    >
      <div aria-busy={isFetching || undefined}>
        {!data || (!latest && behind && !query.isError) ? (
          <>
            {/* The project already carries the latest health, even while its report is loading or unavailable. */}
            {project.health ? <HealthSummary project={project} className="mb-2" /> : null}
            {query.isError ? <LoadFailed error={query.error} onRetry={() => void refetch()} /> : <Loading />}
          </>
        ) : (
          <>
            {latest ? (
              <UpdateCard update={latest} latest className="rounded-lg border border-line bg-white px-4 py-4" />
            ) : query.isError ? null : (
              <p className="rounded-lg border border-dashed border-stone-300 bg-white px-4 py-4 text-sm text-stone-500">
                {t(project.archived ? 'tracker.project.updatesEmptyArchived' : 'tracker.project.updatesEmpty')}
              </p>
            )}
            {query.isError && !query.isFetchNextPageError ? (
              <div className="mt-3">
                <LoadFailed error={query.error} onRetry={() => void refetch()} />
              </div>
            ) : null}
            {loaded > 1 || query.hasNextPage ? (
              <details className="group mt-2" onToggle={(event) => setShowHistory(event.currentTarget.open)}>
                <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-1 rounded pr-2 text-xs font-medium text-stone-600 hover:text-stone-900 md:min-h-8 [&::-webkit-details-marker]:hidden">
                  <ChevronRight aria-hidden className="size-3.5 transition-transform group-open:rotate-90" />
                  {t('tracker.project.earlierUpdates')}
                  <span className="ml-0.5 font-normal text-stone-500 tabular-nums">
                    {loaded - 1}
                    {query.hasNextPage ? '+' : ''}
                  </span>
                </summary>
                {showHistory && loaded > 1 ? (
                  <ol className="mt-1 divide-y divide-stone-100 overflow-hidden rounded-lg border border-line bg-white">
                    {data.pages.map((page, index) => page.items.map((update, item) =>
                      index === 0 && item === 0 ? null : (
                        <li key={update.id}>
                          <UpdateCard update={update} className="px-4 py-3" />
                        </li>
                      )
                    ))}
                  </ol>
                ) : null}
                {query.isFetchNextPageError ? <ActionError error={query.error} className="mt-2" /> : null}
                {query.hasNextPage ? (
                  <Button size="sm" loading={query.isFetchingNextPage} disabled={isFetching} onClick={() => void query.fetchNextPage()} className="mt-2">
                    {t('tracker.common.loadMore')}
                  </Button>
                ) : null}
              </details>
            ) : null}
          </>
        )}
      </div>
    </Section>
  )
}

function UpdateCard({ update, latest = false, className }: { update: ProjectUpdate; latest?: boolean; className?: string }) {
  const { locale } = useText()
  return (
    <article className={className}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-stone-500">
        <HealthBadge health={update.health} className={latest ? 'text-sm' : undefined} />
        <span className="flex max-w-full min-w-0 items-center gap-1.5 text-stone-700">
          <ActorAvatar actor={update.author} />
          <ActorName actor={update.author} />
        </span>
        <time dateTime={update.createdAt} title={formatRelative(update.createdAt, locale)} className="tabular-nums">
          {formatDateTime(update.createdAt, locale)}
        </time>
      </header>
      <Markdown source={update.body} className="mt-2 max-w-prose text-sm break-words" />
    </article>
  )
}

function PreviousUpdate({ project }: { project: ProjectSummary }) {
  const { t } = useText()
  const { query, latest, behind } = useUpdateHistory(project)
  if (query.isError) return <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
  if (behind || !latest) return <Loading />
  return (
    <div className="max-h-36 overflow-y-auto rounded-lg border border-line bg-stone-50 px-3 py-2.5">
      <p className="mb-1.5 text-xs font-medium text-stone-500">{t('tracker.project.latestUpdate')}</p>
      <UpdateCard update={latest} />
    </div>
  )
}

function PostUpdateDialog({ project, initial, onClose }: { project: ProjectSummary; initial?: Draft; onClose: (draft?: Draft) => void }) {
  const { t } = useText()
  const { archived } = project
  const post = usePostProjectUpdate(project.id)
  const [draft, onDraft] = useState<Draft>(initial ?? { health: null, body: '' })
  const [preview, setPreview] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const healthId = useId()
  const firstHealth = useRef<HTMLInputElement>(null)
  const bodyInput = useRef<HTMLTextAreaElement>(null)
  const { health, body } = draft
  const size = new TextEncoder().encode(body).length
  const healthError = submitted && !health
  const tooLong = size > PROJECT_UPDATE_MAX_BYTES
  const bodyError = tooLong ? t('tracker.project.tooLong', { size, max: PROJECT_UPDATE_MAX_BYTES }) : submitted && !body.trim() ? t('tracker.form.required') : undefined

  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (post.isPending || archived) return
    setSubmitted(true)
    if (!health) return firstHealth.current?.focus()
    if (!body.trim() || tooLong) return bodyInput.current?.focus()
    post.mutate(
      { health, body },
      {
        onSuccess: () => {
          onClose()
          showToast({ tone: 'success', title: t('tracker.project.updatePosted') })
        },
      }
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !post.isPending) onClose(draft)
      }}
      size="lg"
      title={<span className="break-words">{t('tracker.project.updateTitle', { name: project.name })}</span>}
      description={t('tracker.project.postUpdateLead')}
    >
      <form noValidate onSubmit={submit} className="space-y-4">
        {project.health ? <PreviousUpdate project={project} /> : null}
        <fieldset aria-describedby={healthError ? `${healthId}-error` : undefined}>
          <legend className="flex items-center gap-2 text-sm font-medium text-stone-800">
            {t('tracker.project.health')}
            <span className="rounded bg-stone-100 px-1.5 py-px text-[11px] font-medium text-stone-500">{t('tracker.common.required')}</span>
          </legend>
          <div className="mt-1.5 grid grid-cols-3 gap-1.5 sm:gap-2">
            {PROJECT_HEALTHS.map((value, index) => {
              const { Icon, tone } = HEALTH_LOOK[value]
              return (
                <label
                  key={value}
                  className={cn('flex min-h-11 cursor-pointer items-center justify-center gap-1 rounded-md border px-1 text-xs has-focus-visible:outline-2 has-focus-visible:outline-accent sm:gap-2 sm:px-3 sm:text-sm', health === value ? 'border-accent bg-accent-soft' : 'border-line bg-white hover:border-stone-400')}
                >
                  <input
                    ref={index === 0 ? firstHealth : undefined}
                    autoFocus={health ? health === value : index === 0}
                    type="radio"
                    name={healthId}
                    value={value}
                    required
                    checked={health === value}
                    disabled={post.isPending}
                    onChange={() => onDraft({ ...draft, health: value })}
                    className="accent-[var(--color-accent)] max-sm:sr-only"
                  />
                  <span className={cn('inline-flex items-center gap-1 font-medium', tone)}>
                    <Icon aria-hidden className="size-4" />
                    {t(HEALTH_TEXT[value])}
                  </span>
                </label>
              )
            })}
          </div>
          {healthError ? (
            <p id={`${healthId}-error`} className="mt-1.5 text-xs text-bad-ink">
              {t('tracker.project.healthRequired')}
            </p>
          ) : null}
        </fieldset>
        <Field
          id="project-update-body"
          label={t('tracker.project.updateBody')}
          required
          hint={t('tracker.project.updateBodyHint')}
          error={bodyError}
          aside={
            <button type="button" className="min-h-7 rounded px-1.5 text-accent-strong hover:bg-accent-soft" disabled={!body.trim() || tooLong} onClick={() => setPreview(!preview)}>
              {t(preview ? 'tracker.doc.write' : 'tracker.doc.preview')}
            </button>
          }
        >
          <div hidden={preview}>
            <TextArea
              ref={bodyInput}
              id="project-update-body"
              rows={6}
              required
              value={body}
              placeholder={t('tracker.project.updateBodyPlaceholder')}
              invalid={Boolean(bodyError)}
              disabled={post.isPending}
              onChange={(event) => onDraft({ ...draft, body: event.target.value })}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.nativeEvent.isComposing) return
                event.preventDefault()
                event.currentTarget.form?.requestSubmit()
              }}
            />
          </div>
          {preview ? <Markdown source={body} className="max-h-60 min-h-36 overflow-y-auto rounded-md border border-line px-3 py-2 break-words" /> : null}
        </Field>
        {archived ? (
          <Notice tone="warning" title={t('tracker.project.archivedTitle')}>
            {t('tracker.project.archivedBody')}
          </Notice>
        ) : post.error ? (
          <ActionError error={post.error} />
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={() => onClose(draft)} disabled={post.isPending}>
            {t('tracker.common.cancel')}
          </Button>
          <Button type="submit" tone="primary" loading={post.isPending} disabled={archived}>
            {t('tracker.project.postSubmit')}
            {!preview ? <span aria-hidden className="ml-1 text-xs opacity-80 max-sm:hidden">{MOD_KEY} ↵</span> : null}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
