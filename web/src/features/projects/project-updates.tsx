// A project's reports: what people last said about its health, the earlier
// ones, and posting a new one. Health is only ever what a report states —
// never derived from dates or issues — so a project nobody reported on has
// none. Reports cannot be edited; a later one corrects an earlier one.
import { useInfiniteQuery } from '@tanstack/react-query'
import { ChevronRight, CircleCheck, MessageSquarePlus, OctagonAlert, TriangleAlert, type LucideIcon } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { projectUpdatesQuery, usePostProjectUpdate } from '../../api/project-delivery'
import type { ProjectHealth, ProjectUpdate } from '../../api/tracker'
import type { MessageId } from '../../copy'
import { useText } from '../../i18n'
import { ActionError, Button, cn, Dialog, Field, formatDateTime, formatRelative, Loading, LoadFailed, Markdown, Notice, Section, showToast, TextArea } from '../../ui'
import { ActorAvatar, ActorName } from '../agents/actor'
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
export function HealthBadge({ health, className }: { health: ProjectHealth | null; className?: string }) {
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
const EMPTY_DRAFT: Draft = { health: null, body: '' }

export function ProjectUpdates({ project }: { project: ProjectSummary }) {
  const { t } = useText()
  const query = useInfiniteQuery(projectUpdatesQuery(project.id))
  const [composing, setComposing] = useState(false)
  const [showHistory, setShowHistory] = useState(false)
  // Kept here, so closing the dialog by accident loses no text.
  const [draft, setDraft] = useState(EMPTY_DRAFT)
  const { data, isFetching, refetch } = query
  const latest = data?.pages[0]?.items[0]
  const loaded = data?.pages.reduce((count, page) => count + page.items.length, 0) ?? 0

  // The history is not polled. The project list is, and its `lastUpdateAt`
  // tells when someone else has posted; each new value refreshes this once.
  const behind = data !== undefined && isHistoryBehind(latest?.createdAt ?? null, project.lastUpdateAt)
  const refreshedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!behind || isFetching || refreshedFor.current === project.lastUpdateAt) return
    refreshedFor.current = project.lastUpdateAt
    void refetch()
  }, [behind, isFetching, project.lastUpdateAt, refetch])

  return (
    <Section
      title={t('tracker.project.latestUpdate')}
      actions={
        project.archived ? undefined : (
          <Button size="sm" icon={<MessageSquarePlus />} onClick={() => setComposing(true)}>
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
      {composing ? <PostUpdateDialog projectId={project.id} archived={project.archived} draft={draft} onDraft={setDraft} onClose={() => setComposing(false)} /> : null}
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

/** `archived`: someone archived the project while this was open. The text stays readable to copy, but can no longer be posted. */
function PostUpdateDialog({ projectId, archived, draft, onDraft, onClose }: { projectId: string; archived: boolean; draft: Draft; onDraft: (draft: Draft) => void; onClose: () => void }) {
  const { t } = useText()
  const post = usePostProjectUpdate(projectId)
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
          onDraft(EMPTY_DRAFT)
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
        if (!open && !post.isPending) onClose()
      }}
      title={t('tracker.project.postUpdate')}
      description={t('tracker.project.postUpdateLead')}
    >
      <form noValidate onSubmit={submit} className="space-y-4">
        <fieldset aria-describedby={healthError ? `${healthId}-error` : undefined}>
          <legend className="flex items-center gap-2 text-sm font-medium text-stone-800">
            {t('tracker.project.health')}
            <span className="rounded bg-stone-100 px-1.5 py-px text-[11px] font-medium text-stone-500">{t('tracker.common.required')}</span>
          </legend>
          <div className="mt-1.5 grid gap-2 sm:grid-cols-3">
            {PROJECT_HEALTHS.map((value, index) => {
              const { Icon, tone } = HEALTH_LOOK[value]
              return (
                <label
                  key={value}
                  className={cn('flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 text-sm', health === value ? 'border-accent bg-accent-soft' : 'border-stone-300 bg-white hover:border-stone-400')}
                >
                  <input
                    ref={index === 0 ? firstHealth : undefined}
                    autoFocus={index === 0}
                    type="radio"
                    name={healthId}
                    value={value}
                    required
                    checked={health === value}
                    disabled={post.isPending}
                    onChange={() => onDraft({ ...draft, health: value })}
                    className="accent-[var(--color-accent)]"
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
        <Field id="project-update-body" label={t('tracker.project.updateBody')} required hint={t('tracker.project.updateBodyHint')} error={bodyError}>
          <TextArea
            ref={bodyInput}
            id="project-update-body"
            rows={6}
            value={body}
            placeholder={t('tracker.project.updateBodyPlaceholder')}
            invalid={Boolean(bodyError)}
            disabled={post.isPending}
            onChange={(event) => onDraft({ ...draft, body: event.target.value })}
          />
        </Field>
        {archived ? (
          <Notice tone="warning" title={t('tracker.project.archivedTitle')}>
            {t('tracker.project.archivedBody')}
          </Notice>
        ) : post.error ? (
          <ActionError error={post.error} />
        ) : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} disabled={post.isPending}>
            {t('tracker.common.cancel')}
          </Button>
          <Button type="submit" tone="primary" loading={post.isPending} disabled={archived}>
            {t('tracker.project.postSubmit')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
