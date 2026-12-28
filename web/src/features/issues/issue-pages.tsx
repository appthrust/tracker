import { hashKey, useInfiniteQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ISSUE_PAGE_SIZE, issuesQuery } from '../../api/queries'
import type { Filter, GroupBy, IssueSummary, Sort, Status, ViewLayout } from '../../api/tracker'
import { useText } from '../../i18n'
import { Button, LoadFailed, Loading } from '../../ui'
import { statusColumns, type SectionPlan } from './issue-sections'

const NO_ISSUES: IssueSummary[] = []

type Page = {
  items: IssueSummary[]
  isPending: boolean
  isFetching: boolean
  error: Error | null
  next?: () => void
  retry: () => void
}

export function useIssuePages(filter: Filter, sort: Sort, enabled = true): Page {
  const { data, isPending, isFetching, error, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery({ ...issuesQuery(filter, sort), enabled })
  const items = useMemo(() => {
    if (!data) return NO_ISSUES
    return data.pages.length === 1 ? data.pages[0]!.items : data.pages.flatMap((page) => page.items)
  }, [data])
  return useMemo(() => ({
    items, isPending, isFetching, error,
    next: hasNextPage ? () => void fetchNextPage({ cancelRefetch: false }) : undefined,
    retry: () => void (isFetchNextPageError ? fetchNextPage() : refetch()),
  }), [items, isPending, isFetching, error, hasNextPage, isFetchNextPageError, fetchNextPage, refetch])
}

type Stream = { id: string; issues: IssueSummary[]; page?: Page; reader?: ReactNode }
export type PagedColumn = Stream & { status: Status; count: number }
export type PagedSection = SectionPlan & Stream & { columns: PagedColumn[] }

/** Observe one boundary at a time. Nested list and board scrollports clip intersections too. */
function useNearEnd(load?: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const node = ref.current
    if (!node || !load || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting && entry.boundingClientRect.bottom > 0 && !node.contains(document.activeElement)) load()
    }, { rootMargin: '160px', scrollMargin: '160px' } as IntersectionObserverInit)
    observer.observe(node)
    return () => observer.disconnect()
  }, [load])
  return ref
}

export function PageControls({ page, count }: { page?: Page; count?: number }) {
  const { t } = useText()
  const ref = useNearEnd(page && !page.isFetching && !page.error ? page.next : undefined)
  if (!page) return null
  if (page.isPending) return <Loading className="px-6" />
  if (page.error) return <div className="p-3"><LoadFailed error={page.error} onRetry={page.retry} /></div>
  if (!page.next) return null
  const loaded = page.items.length
  return (
    <div ref={ref} className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 py-2 [overflow-anchor:none]">
      {count !== undefined && count > loaded ? <span className="text-xs text-stone-500 tabular-nums">{t('tracker.list.loaded', { loaded, count })}</span> : null}
      <Button size="sm" tone="ghost" loading={page.isFetching} onClick={page.next}>
        {page.isFetching ? t('tracker.common.loading') : t('tracker.common.loadMore')}
      </Button>
    </div>
  )
}

type Publish = (id: string, page?: Page) => void

/** Each visible status or expanded group owns one cursor. Reserve space for
 * unloaded columns, or the first paint will request every status at once. */
function SectionReader({ reserve, filter, sort, id, publish }: {
  reserve: number; filter: Filter; sort: Sort; id: string; publish: Publish
}) {
  const [started, setStarted] = useState(!reserve || typeof IntersectionObserver === 'undefined')
  const start = useCallback(() => setStarted(true), [])
  const ref = useNearEnd(started ? undefined : start)
  const page = useIssuePages(filter, sort, started)
  useLayoutEffect(() => {
    if (started && !page.isPending) publish(id, page)
  }, [started, id, page, publish])
  useLayoutEffect(() => () => publish(id), [id, publish])
  if (started && !page.isPending) return null
  return (
    <div ref={ref} style={{ height: reserve || undefined }}>
      {started ? <Loading className="px-6" /> : null}
    </div>
  )
}

/** Keep explicit choices separate by viewer and project; blocked storage still works in memory. */
export function useSectionToggles(workspaceId: string, subject: string, project?: string[]) {
  const storageKey = `tracker.issueGroups.${JSON.stringify([workspaceId, subject, project])}`
  const [changes, setChanges] = useState<Record<string, Record<string, boolean>>>({})
  const saved = useMemo<Record<string, boolean>>(() => {
    try {
      const entries = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
      return Object.fromEntries(Object.entries(entries).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'))
    } catch {
      return {}
    }
  }, [storageKey])
  const toggled = changes[storageKey] ?? saved
  const toggle = (key: string, collapsed: boolean) => {
    const next = { ...toggled, [key]: !collapsed }
    setChanges((current) => ({ ...current, [storageKey]: next }))
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      // The in-memory choices survive switching between projects on this page.
    }
  }
  return { toggled, toggle }
}

/** The page, drag/drop and keyboard commands share the same ordered snapshot. Never reuse a snapshot across scopes or sorts. */
export function useSectionPages(plans: SectionPlan[], sort: Sort, layout: ViewLayout, groupBy: GroupBy, statuses: Status[]) {
  const [pages, setPages] = useState(() => new Map<string, Page>())
  const publish = useCallback<Publish>((id, page) => {
    setPages((previous) => {
      const next = new Map(previous)
      if (page) next.set(id, page)
      else next.delete(id)
      return next
    })
  }, [])
  const streams = useMemo(() => {
    const stream = (filter: Filter | null, count: number, column: boolean) => {
      if (!filter) return { id: '', reader: null }
      const id = hashKey([filter, sort])
      const reserve = column ? Math.min(count, ISSUE_PAGE_SIZE) * (layout === 'board' ? 144 : 40) : 0
      return { id, reader: <SectionReader key={id} reserve={reserve} id={id} filter={filter} sort={sort} publish={publish} /> }
    }
    return plans.map((plan) => {
      const byColumn = layout === 'board' || groupBy === 'none'
      const columns = byColumn && !plan.collapsed ? statusColumns(statuses, plan.filter, plan.byStatus).map(({ status, count, filter }) => ({
        status, count, ...stream(filter, count, true),
      })) : []
      return { ...plan, ...stream(byColumn ? null : plan.filter, plan.count, false), columns }
    })
  }, [plans, sort, layout, groupBy, statuses, publish])
  return useMemo<PagedSection[]>(() => {
    const loaded = (id: string) => {
      const page = pages.get(id)
      return { page, issues: page?.items ?? NO_ISSUES }
    }
    return streams.map((stream) => ({
      ...stream, ...loaded(stream.id),
      columns: stream.columns.map((column) => ({ ...column, ...loaded(column.id) })),
    }))
  }, [streams, pages])
}
