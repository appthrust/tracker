import type { ViewLayout } from '../api/tracker'
import { listHref, parseFilterParam, parseGroupParam, parseLayoutParam, parseSortParam, paths, validateListSearch, validatePortfolioSearch } from './paths'

export type TeamArea = 'issues' | 'sprint' | 'projects' | 'home'

/** The route owns the scope. Switching teams carries presentation, never a
 * previous team's project, filter, saved view, or open issue panel. */
export function teamNavigation(path: string, raw: Record<string, unknown>, lastLayout: ViewLayout) {
  const list = validateListSearch(raw)
  const portfolio = validatePortfolioSearch(raw)
  const area: TeamArea = path === paths.board || path === paths.issues ? 'issues'
    : path === paths.currentSprint ? 'sprint'
    : path === paths.projects || path === paths.timeline ? 'projects' : 'home'
  const layout = path === paths.board ? 'board' : path === paths.issues ? 'list'
    : area === 'sprint' ? parseLayoutParam(list.layout) ?? 'board' : lastLayout
  const filter = parseFilterParam(list.filter)
  const teamId = area === 'projects' ? portfolio.team : area !== 'home' && filter?.team?.length === 1 ? filter.team[0] : undefined
  const myIssues = area === 'issues' && !filter?.team && filter?.assignee?.length === 1 && filter.assignee[0] === 'me'
  const issuePath = layout === 'board' ? paths.board : paths.issues
  function href(id: string, destination: TeamArea = area) {
    if (destination === 'home') return paths.team(id)
    if (destination === 'projects') {
      const params = new URLSearchParams({ team: id })
      if (path === paths.timeline) {
        if (portfolio.scale) params.set('scale', portfolio.scale)
        if (portfolio.date) params.set('date', portfolio.date)
        return `${paths.timeline}?${params}`
      }
      return `${paths.projects}?${params}`
    }
    const sprint = destination === 'sprint'
    const target = listHref(sprint ? paths.currentSprint : issuePath, {
      filter: sprint ? { team: [id], sprint: ['active'] } : { team: [id] },
      sort: destination === area ? parseSortParam(list.sort) : undefined,
      group: destination === area ? parseGroupParam(list.group) : undefined,
    })
    return sprint && layout === 'list' ? `${target}&layout=list` : target
  }
  return { area, layout, issuePath, teamId, myIssues, href }
}

export type TeamNavigation = ReturnType<typeof teamNavigation>
