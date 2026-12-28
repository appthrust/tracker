import { ListFilter } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Filter, Status, StatusCategory } from '../../api/tracker'
import type { IssueGroupSummary } from '../../api/issue-groups'
import { useText } from '../../i18n'
import { compactFilter } from '../../model/issues'
import { cn } from '../../ui'

const active: StatusCategory[] = ['unstarted', 'started']
const backlog: StatusCategory[] = ['backlog']
const tabs = [
  { label: 'tracker.project.filterAll', category: undefined },
  { label: 'tracker.nav.active', category: active },
  { label: 'tracker.category.backlog', category: backlog },
] as const

export function quickTab(filter: Filter) {
  if (filter.status?.length) return undefined
  const selected = filter.category ?? []
  return tabs.find(({ category }) => category ? category.length === selected.length && category.every((key) => selected.includes(key)) : !selected.length)
}

/** Status totals already come from the list query. A tab click never needs a
 * second summary request, nor does it require loading all matching issues. */
export function IssueToolbar({ filter, groups, statuses, onFilter, layout, children }: {
  filter: Filter; groups?: IssueGroupSummary[]; statuses: Status[]; onFilter: (filter: Filter) => void; layout: ReactNode; children: ReactNode
}) {
  const { t } = useText()
  const selected = quickTab(filter)
  const extras = compactFilter({ ...filter, category: selected ? undefined : filter.category, team: filter.team?.length === 1 ? undefined : filter.team, project: undefined })
  const count = Object.keys(extras).length
  const totals = new Map(groups?.map((group) => [group.key, group.count]))
  return (
    <div className="relative shrink-0 border-b border-line bg-white">
      <div className="absolute inset-y-0 left-2 flex h-11 max-w-[calc(100%-8.5rem)] items-center gap-0.5 overflow-x-auto sm:left-5 sm:max-w-[calc(100%-14rem)]">
        {tabs.map((tab) => (
          <button
            type="button" key={tab.label} aria-pressed={selected === tab}
            className={cn('flex h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium whitespace-nowrap focus-visible:-outline-offset-2 sm:px-2.5 md:h-7', selected === tab ? 'bg-stone-100 text-stone-900' : 'text-stone-500 hover:bg-stone-50 hover:text-stone-900')}
            onClick={() => onFilter({ ...filter, status: undefined, category: tab.category })}
          >
            {t(tab.label)}
            {groups ? <span className="text-[11px] font-normal text-stone-500 tabular-nums max-sm:hidden">{statuses.reduce((sum, status) => sum + (!tab.category || tab.category.includes(status.category) ? totals.get(status.id) ?? 0 : 0), 0)}</span> : null}
          </button>
        ))}
      </div>
      <details className="group max-h-[45dvh] overflow-y-auto">
        <summary className="my-1.5 mr-[5.25rem] ml-auto flex h-8 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md px-2 text-xs text-stone-600 group-open:bg-stone-100 hover:bg-stone-100 sm:mr-24 [&::-webkit-details-marker]:hidden">
          <ListFilter aria-hidden className="size-4" />
          <span className="max-sm:sr-only">{t('tracker.nav.filters')}</span>
          {count > 0 ? <span className="rounded bg-accent-soft px-1 text-accent-strong">{count}</span> : null}
        </summary>
        {children}
      </details>
      <div className="absolute top-1.5 right-2 sm:right-5">{layout}</div>
    </div>
  )
}
