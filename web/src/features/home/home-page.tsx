// `/`: where the day starts. Three short previews — open requests, started
// work, and what to pick up next (queues.ts) — with a search box and links to
// the lists they come from, closed issues included. Each preview loads, fails
// and retries on its own. The page follows the shell's project scope (the
// last one a list was scoped to) and changes it in place; it is not in this
// URL, because `/?project=` is a list link (routes/pages.tsx). Keys: J/K (or
// ↓/↑) move between rows, Enter opens the issue, `/` focuses the search, and
// the palette and E act on the focused row.
import { useQueries, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ArrowRight, Inbox, Plus, Search } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { inboxQuery } from '../../api/queries'
import type { IssueSummary, StatusCategory } from '../../api/tracker'
import { useText } from '../../i18n'
import { levelOf } from '../../model/issues'
import { listHref, paths } from '../../routes/paths'
import { ActionError, Button, cn, formatDateTime, formatRelative, HrefLink, Kbd, LoadFailed, splitHref, TextInput, useDocumentTitle } from '../../ui'
import { ActorAvatar } from '../agents/actor'
import { OpenRequestMarker, RunLine } from '../agents/run-status'
import { FILTER_INPUT_ID } from '../issues/filter-bar'
import { ProjectPill, ProjectScopeSwitcher } from '../issues/projects'
import { useReference } from '../issues/use-reference'
import { PriorityIcon, StatusIcon, TypeIcon } from '../issues/visuals'
import { isPlainShortcut, setUi, useUi } from '../ui-state'
import { HOME_PREVIEW_ROWS, HOME_QUEUES, homeQueueQuery, type HomeQueueId } from './queues'
import { searchHref } from './search'

/** Categories no preview covers, linked at the end of the page. */
const BROWSE: readonly StatusCategory[] = ['backlog', 'completed', 'canceled']

const TEXT_LINK = 'inline-flex min-h-10 items-center gap-1 rounded text-xs font-medium text-accent-strong hover:underline md:min-h-6'

export function HomePage() {
  const { t } = useText()
  useDocumentTitle(t('tracker.nav.home'))
  const scope = useUi((state) => state.scope)
  const results = useQueries({ queries: HOME_QUEUES.map((queue) => homeQueueQuery(queue, scope)) })
  const inboxCount = useQuery(inboxQuery).data?.length ?? 0
  const rowsRef = useQueueNavigation(results, scope)
  const text: Record<HomeQueueId, { title: string; lead: string; empty: string }> = {
    decisions: { title: t('tracker.home.decisions'), lead: t('tracker.home.decisionsLead'), empty: t('tracker.home.decisionsEmpty') },
    started: { title: t('tracker.home.started'), lead: t('tracker.home.startedLead'), empty: t('tracker.home.startedEmpty') },
    next: { title: t('tracker.home.next'), lead: t('tracker.home.nextLead'), empty: t('tracker.home.nextEmpty') },
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-white px-4 sm:px-6">
        <h1 className="shrink-0 text-[15px] font-semibold text-stone-900">{t('tracker.nav.home')}</h1>
        <ProjectScopeSwitcher value={scope} many={0} onChange={(next) => setUi({ scope: next })} />
        <Button tone="primary" size="sm" icon={<Plus />} onClick={() => setUi({ newIssue: {} })} title={t('tracker.nav.newIssue')} className="ml-auto">
          <span className="max-sm:sr-only">{t('tracker.nav.newIssue')}</span>
          <Kbd className="border-white/30 bg-white/15 text-white max-sm:hidden">C</Kbd>
        </Button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl space-y-8 px-4 py-6 sm:px-6">
          <SearchForm scope={scope} />
          <div ref={rowsRef} className="space-y-8">
            {HOME_QUEUES.map((queue, index) => {
              const result = results[index]!
              const { title, lead, empty } = text[queue.id]
              return (
                <QueueSection
                  key={queue.id}
                  title={title}
                  lead={lead}
                  count={result.data?.items.length}
                  href={listHref(paths.issues, { filter: queue.filter, sort: queue.sort, project: scope })}
                  aside={
                    // The queue is the whole team's; the caller's own share is the inbox.
                    queue.id === 'decisions' && inboxCount > 0 ? (
                      <HrefLink href={paths.inbox} className={TEXT_LINK}>
                        <Inbox aria-hidden className="size-3.5" />
                        {t('tracker.inbox.count', { count: inboxCount })}
                      </HrefLink>
                    ) : null
                  }
                >
                  {result.isPending ? (
                    <RowsLoading />
                  ) : !result.data ? (
                    <LoadFailed error={result.error} onRetry={() => void result.refetch()} />
                  ) : (
                    <>
                      {result.data.items.length === 0 ? (
                        <div className="flex flex-wrap items-center gap-x-3 rounded-lg border border-dashed border-stone-300 px-4 py-3 text-[13px] text-stone-500">
                          <p>{empty}</p>
                          {queue.id === 'next' ? (
                            <HrefLink href={listHref(paths.issues, { filter: { category: ['backlog'] }, sort: 'priority', project: scope })} className={TEXT_LINK}>
                              {t('tracker.home.pickFromBacklog')}
                              <ArrowRight aria-hidden className="size-3.5" />
                            </HrefLink>
                          ) : null}
                        </div>
                      ) : (
                        <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-line bg-white">
                          {result.data.items.slice(0, HOME_PREVIEW_ROWS).map((issue) => (
                            <HomeRow key={issue.id} issue={issue} showProject={scope === null} />
                          ))}
                        </ul>
                      )}
                      {result.isError ? <ActionError error={result.error} className="mt-2" /> : null}
                    </>
                  )}
                </QueueSection>
              )
            })}
          </div>
          <nav aria-label={t('tracker.home.browse')} className="flex flex-wrap items-center gap-x-4 border-t border-line pt-4">
            <span aria-hidden className="text-xs text-stone-500">
              {t('tracker.home.browse')}
            </span>
            {BROWSE.map((category) => (
              <HrefLink key={category} href={listHref(paths.issues, { filter: { category: [category] }, project: scope })} className={TEXT_LINK}>
                {t(`tracker.category.${category}`)}
              </HrefLink>
            ))}
            <HrefLink href={listHref(paths.issues, { project: scope })} className={TEXT_LINK}>
              {t('tracker.nav.issues')}
            </HrefLink>
          </nav>
        </div>
      </div>
    </div>
  )
}

/** Opens the issue with the typed identifier, else the list filtered to the words, closed issues included; `/` focuses it like the list's own text filter. */
function SearchForm({ scope }: { scope: string | null }) {
  const { t } = useText()
  const navigate = useNavigate()
  const { workspace } = useReference()
  const [q, setQ] = useState('')
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const { to, search } = splitHref(searchHref(q, workspace.key, scope))
    void navigate({ to, search } as never)
  }
  return (
    <form role="search" onSubmit={submit} className="flex items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <label htmlFor={FILTER_INPUT_ID} className="sr-only">
          {t('tracker.filter.search')}
        </label>
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-stone-400" />
        <TextInput
          id={FILTER_INPUT_ID}
          type="search"
          enterKeyHint="search"
          autoComplete="off"
          value={q}
          onChange={(event) => setQ(event.target.value)}
          placeholder={t('tracker.home.searchPlaceholder')}
          className="pr-10 pl-9"
          aria-describedby={undefined}
        />
        {q ? null : <Kbd className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 max-md:hidden">/</Kbd>}
      </div>
      <Button type="submit">{t('tracker.home.search')}</Button>
    </form>
  )
}

/** Home and team previews share keyboard navigation and a single palette selection. */
export function useQueueNavigation(results: { data?: { items: IssueSummary[] }; dataUpdatedAt: number }[], scope: string | null) {
  const rowsRef = useRef<HTMLDivElement>(null)
  const stamp = results.map((result) => result.dataUpdatedAt).join()
  useEffect(() => {
    const shown = results.flatMap((result) => result.data?.items.slice(0, HOME_PREVIEW_ROWS) ?? [])
    const context = [...new Map(shown.map((issue) => [issue.id, issue])).values()]
    setUi((state) => ({ context, selectedIds: [], focusedId: context.some((issue) => issue.id === state.focusedId) ? state.focusedId : null }))
  }, [scope, stamp])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPlainShortcut(event) || event.shiftKey) return
      const step = event.key === 'j' || event.key === 'ArrowDown' ? 1 : event.key === 'k' || event.key === 'ArrowUp' ? -1 : 0
      if (!step) return
      const links = [...(rowsRef.current?.querySelectorAll<HTMLElement>('[data-home-issue]') ?? [])]
      if (!links.length) return
      event.preventDefault()
      const index = links.indexOf(document.activeElement as HTMLElement)
      const next = links[index === -1 ? (step > 0 ? 0 : links.length - 1) : Math.min(Math.max(index + step, 0), links.length - 1)]!
      next.focus({ preventScroll: true })
      next.scrollIntoView({ block: 'nearest' })
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      setUi({ context: [], focusedId: null, selectedIds: [] })
    }
  }, [])
  return rowsRef
}

/** `count` is what was fetched, so past the preview it only says "more than that". */
export function QueueSection({ title, lead, count, href, aside, children }: { title: string; lead: string; count: number | undefined; href: string; aside?: ReactNode; children: ReactNode }) {
  const { t } = useText()
  const headingId = useId()
  const shownCount = count === undefined ? undefined : count > HOME_PREVIEW_ROWS ? `${HOME_PREVIEW_ROWS}+` : String(count)
  return (
    <section aria-labelledby={headingId}>
      <div className="mb-2 flex flex-wrap items-end justify-between gap-x-4">
        <div className="min-w-0">
          <div className="flex items-baseline gap-2">
            <h2 id={headingId} className="text-sm font-semibold text-stone-900">
              {title}
            </h2>
            {shownCount ? (
              <span className="text-xs text-stone-500 tabular-nums">
                <span className="sr-only">{t('tracker.list.count', { count: shownCount })}</span>
                <span aria-hidden>{shownCount}</span>
              </span>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs text-stone-500">{lead}</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4">
          {aside}
          <HrefLink href={href} className={TEXT_LINK}>
            {t('tracker.home.seeAll')}
            <span className="sr-only">: {title}</span>
            <ArrowRight aria-hidden className="size-3.5" />
          </HrefLink>
        </div>
      </div>
      {children}
    </section>
  )
}

/** One link per row, stretched over it; on a phone the title takes its own line. */
function HomeRow({ issue, showProject }: { issue: IssueSummary; showProject: boolean }) {
  const { t, locale } = useText()
  const { statusById, projectById } = useReference()
  const focused = useUi((state) => state.focusedId === issue.id)
  const status = statusById.get(issue.statusId)
  const project = showProject && issue.projectId ? projectById.get(issue.projectId) : undefined
  const priority = t(`tracker.priority.${issue.priority}`)
  return (
    <li
      onFocus={() => setUi({ focusedId: issue.id })}
      className={cn(
        'relative flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-2 text-[13px] hover:bg-stone-50 sm:flex-nowrap sm:px-4',
        focused && 'bg-stone-50 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent'
      )}
    >
      <span className="flex shrink-0" title={priority}>
        <PriorityIcon priority={issue.priority} />
        <span className="sr-only">{priority}</span>
      </span>
      <span className="shrink-0 font-mono text-xs text-stone-500 tabular-nums sm:w-16 sm:truncate">{issue.identifier}</span>
      <span className="flex shrink-0 items-center gap-1.5 text-xs text-stone-500 sm:w-24">
        <StatusIcon status={status} />
        <span className="max-w-24 truncate">{status?.name}</span>
      </span>
      {levelOf(issue.type) > 0 ? (
        <span className="flex shrink-0" title={t(`tracker.type.${issue.type}`)}>
          <TypeIcon type={issue.type} />
          <span className="sr-only">{t(`tracker.type.${issue.type}`)}</span>
        </span>
      ) : null}
      <HrefLink
        href={paths.issue(issue.identifier)}
        data-home-issue={issue.id}
        className="min-w-0 font-medium text-stone-800 after:absolute after:inset-0 hover:text-stone-950 focus-visible:outline-none focus-visible:after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent max-sm:order-last max-sm:line-clamp-2 max-sm:basis-full sm:flex-1 sm:truncate"
      >
        {issue.title}
      </HrefLink>
      <span className="ml-auto flex min-w-0 items-center gap-2 sm:max-w-1/2">
        {issue.activeRun ? <RunLine run={issue.activeRun} variant="row" /> : null}
        <OpenRequestMarker count={issue.openRequestCount} />
        {project ? (
          <span className="hidden shrink-0 md:inline-flex">
            <ProjectPill project={project} />
          </span>
        ) : null}
        <time dateTime={issue.updatedAt} title={formatDateTime(issue.updatedAt, locale)} className="hidden shrink-0 text-right text-xs text-stone-500 sm:block sm:min-w-16">
          {formatRelative(issue.updatedAt, locale)}
        </time>
        {issue.assignee ? (
          <span className="flex shrink-0" title={issue.assignee.name}>
            <ActorAvatar actor={issue.assignee} />
            <span className="sr-only">{issue.assignee.name}</span>
          </span>
        ) : (
          <span aria-hidden className="size-5 shrink-0 max-sm:hidden" />
        )}
      </span>
    </li>
  )
}

/** Holds roughly a short preview's height, so the sections below barely move. */
function RowsLoading() {
  const { t } = useText()
  return (
    <div role="status" className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-line bg-white">
      <span className="sr-only">{t('tracker.common.loading')}</span>
      {['w-1/2', 'w-2/3', 'w-2/5'].map((width) => (
        <div key={width} aria-hidden className="flex h-11 items-center gap-3 px-4">
          <span className="h-2.5 w-14 rounded bg-stone-100" />
          <span className={cn('h-2.5 rounded bg-stone-100', width)} />
        </div>
      ))}
    </div>
  )
}
