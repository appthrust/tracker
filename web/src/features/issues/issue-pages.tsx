import { hashKey, useInfiniteQuery } from '@tanstack/react-query'
import { useCallback, useLayoutEffect, useMemo, useState } from 'react'
import { issuesQuery } from '../../api/queries'
import type { Filter, GroupBy, IssueSummary, Sort, Status, ViewLayout } from '../../api/tracker'
import { useText } from '../../i18n'
import { Button, LoadFailed, Loading } from '../../ui'
import { statusColumns, type SectionPlan, type StatusColumn } from './issue-sections'

const NO_ISSUES: IssueSummary[] = []

type Page = {
  items: IssueSummary[]
  isPending: boolean
  isFetching: boolean
  error: Error | null
  next?: () => void
  retry: () => void
}

export function useIssuePages(filter: Filter, sort: Sort): Page {
  const { data, isPending, isFetching, error, isFetchNextPageError, hasNextPage, fetchNextPage, refetch } = useInfiniteQuery(issuesQuery(filter, sort))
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

export type PagedSection = SectionPlan & { issues: IssueSummary[]; page?: Page; columns: StatusColumn[] }

export function PageControls({ page }: { page?: Page }) {
  const { t } = useText()
  if (!page) return null
  if (page.isPending) return <Loading className="px-6" />
  if (page.error) return <div className="p-3"><LoadFailed error={page.error} onRetry={page.retry} /></div>
  if (!page.next) return null
  return (
    <div className="flex justify-center py-2">
      <Button size="sm" loading={page.isFetching} onClick={page.next}>{t('tracker.common.loadMore')}</Button>
    </div>
  )
}

type Publish = (id: string, page?: Page) => void

/** One infinite-query subscription per expanded section. Unmounting removes it from both refresh and keyboard navigation. */
function SectionReader({ id, filter, sort, publish }: { id: string; filter: Filter; sort: Sort; publish: Publish }) {
  const page = useIssuePages(filter, sort)
  useLayoutEffect(() => publish(id, page), [id, page, publish])
  useLayoutEffect(() => () => publish(id), [id, publish])
  return null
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
  const streams = useMemo(() => plans.map((plan) => ({ plan, id: plan.filter && hashKey([plan.filter, sort]) })), [plans, sort])
  const readers = useMemo(() => streams.map(({ plan, id }) => id && plan.filter ? <SectionReader key={id} id={id} filter={plan.filter} sort={sort} publish={publish} /> : null), [streams, sort, publish])
  const sections = useMemo<PagedSection[]>(() => streams.map(({ plan, id }) => {
    const page = id ? pages.get(id) : undefined
    const issues = page?.items ?? NO_ISSUES
    const columns = !plan.collapsed && (layout === 'board' || groupBy === 'none') ? statusColumns(statuses, issues, plan.byStatus) : []
    return { ...plan, page, issues, columns }
  }), [streams, pages, layout, groupBy, statuses])
  return { readers, sections }
}
