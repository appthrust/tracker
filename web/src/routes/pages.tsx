// Page routes. `/settings` redirects to its first tab; list-like routes keep
// their state in the query (routes/paths.ts). `/` was the issue list before
// it became the home page: with any list parameter it still opens that list,
// at `/issues`.
import { useSuspenseQuery } from '@tanstack/react-query'
import { createRoute, notFound, redirect } from '@tanstack/react-router'
import { issueQuery, sprintQuery, viewsQuery } from '../api/queries'
import { InboxPage } from '../features/agents/inbox-page'
import { HomePage } from '../features/home/home-page'
import { IssuePage } from '../features/issues/issue-detail'
import { EpicsPage } from '../features/issues/epics-page'
import { IssuesPage } from '../features/issues/issues-page'
import { ProjectDocumentsPage } from '../features/projects/project-documents'
import { ProjectsPage, ProjectPage } from '../features/projects/projects-page'
import { TeamsPage, TeamPage } from '../features/teams/teams-page'
import { ReportPage } from '../features/report/report-page'
import { SettingsPage, type SettingsTab } from '../features/settings/settings-page'
import { SprintPage } from '../features/sprints/sprint-page'
import { SprintsPage } from '../features/sprints/sprints-page'
import { legacyListTarget, paths, validateListSearch, validatePortfolioSearch } from './paths'
import { notFoundOn404, rootRoute } from './root'

export const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  validateSearch: validateListSearch,
  beforeLoad: ({ search }) => {
    const target = legacyListTarget(search)
    if (target) throw redirect(target as never)
  },
  component: HomePage,
})

const projectsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/projects', validateSearch: validatePortfolioSearch, component: ProjectsPage })
const timelineRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/timeline',
  validateSearch: validatePortfolioSearch,
  component: () => <ProjectsPage timeline />,
})
const documentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/documents',
  component: function DocumentsRoute() {
    const { projectId } = documentsRoute.useParams()
    return <ProjectDocumentsPage key={projectId} projectId={projectId} documentId={undefined} />
  },
})
const documentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId/documents/$documentId',
  component: function DocumentRoute() {
    const { projectId, documentId } = documentRoute.useParams()
    return <ProjectDocumentsPage key={`${projectId}:${documentId}`} projectId={projectId} documentId={documentId} />
  },
})
const projectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectId',
  component: function ProjectRoute() {
    const { projectId } = projectRoute.useParams()
    return <ProjectPage key={projectId} projectId={projectId} />
  },
})

const teamsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/teams', component: TeamsPage })
const teamRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/teams/$teamId',
  component: function TeamRoute() {
    const { teamId } = teamRoute.useParams()
    return <TeamPage key={teamId} teamId={teamId} />
  },
})

export const listRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/issues',
  validateSearch: validateListSearch,
  component: function ListRoute() {
    return <IssuesPage page={{ kind: 'all' }} path={paths.issues} search={listRoute.useSearch()} />
  },
})

export const boardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/board',
  validateSearch: validateListSearch,
  component: function BoardRoute() {
    return <IssuesPage page={{ kind: 'board' }} path={paths.board} search={boardRoute.useSearch()} />
  },
})

export const reportedRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reported',
  validateSearch: validateListSearch,
  component: function ReportedRoute() {
    return <IssuesPage page={{ kind: 'reported' }} path={paths.reported} search={reportedRoute.useSearch()} />
  },
})

export const epicsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/epics',
  validateSearch: (search: Record<string, unknown>): { project?: string } => (typeof search.project === 'string' && search.project ? { project: search.project } : {}),
  component: function EpicsRoute() {
    return <EpicsPage project={epicsRoute.useSearch().project} />
  },
})

export const sprintsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sprints',
  component: SprintsPage,
})

export const sprintRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sprints/$sprintId',
  validateSearch: validateListSearch,
  loader: ({ context, params }) => context.queryClient.ensureQueryData(sprintQuery(params.sprintId)).catch(notFoundOn404),
  component: function SprintRoute() {
    const { sprintId } = sprintRoute.useParams()
    // Remount per sprint so selection, focus and the chart state never leak between sprints.
    return <SprintPage key={sprintId} sprintId={sprintId} search={sprintRoute.useSearch()} />
  },
})

export const currentSprintRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/current-sprint',
  validateSearch: validateListSearch,
  component: function CurrentSprintRoute() {
    return <IssuesPage page={{ kind: 'currentSprint' }} path={paths.currentSprint} search={currentSprintRoute.useSearch()} />
  },
})

export const atWorkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/agents-at-work',
  validateSearch: validateListSearch,
  component: function AtWorkRoute() {
    return <IssuesPage page={{ kind: 'atWork' }} path={paths.atWork} search={atWorkRoute.useSearch()} />
  },
})

export const waitingRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/waiting-for-people',
  validateSearch: validateListSearch,
  component: function WaitingRoute() {
    return <IssuesPage page={{ kind: 'waiting' }} path={paths.waiting} search={waitingRoute.useSearch()} />
  },
})

export const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/inbox',
  validateSearch: (search: Record<string, unknown>): { issue?: string } => (typeof search.issue === 'string' && search.issue ? { issue: search.issue } : {}),
  component: function InboxRoute() {
    return <InboxPage search={inboxRoute.useSearch()} />
  },
})

export const viewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/views/$viewId',
  validateSearch: validateListSearch,
  loader: async ({ context, params }) => {
    // A view created elsewhere (another tab, a teammate's shared view) is not in the cache yet.
    const cached = await context.queryClient.ensureQueryData(viewsQuery)
    const views = cached.some((view) => view.id === params.viewId) ? cached : await context.queryClient.fetchQuery(viewsQuery)
    if (!views.some((view) => view.id === params.viewId)) throw notFound()
  },
  component: function ViewRoute() {
    const { viewId } = viewRoute.useParams()
    const { data: views } = useSuspenseQuery(viewsQuery)
    const view = views.find((candidate) => candidate.id === viewId)
    if (!view) throw notFound()
    // Remount per view so selection and focus never leak between views.
    return <IssuesPage key={view.id} page={{ kind: 'view', view }} path={paths.view(view.id)} search={viewRoute.useSearch()} />
  },
})

export const issueRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/issues/$identifier',
  loader: ({ context, params }) => context.queryClient.ensureQueryData(issueQuery(params.identifier)).catch(notFoundOn404),
  component: function IssueRoute() {
    const { identifier } = issueRoute.useParams()
    return <IssuePage key={identifier.toUpperCase()} identifier={identifier} />
  },
})

export const reportRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/report',
  validateSearch: (search: Record<string, unknown>): { version?: string } => (typeof search.version === 'string' && search.version ? { version: search.version.slice(0, 100) } : {}),
  component: function ReportRoute() {
    return <ReportPage version={reportRoute.useSearch().version} />
  },
})

export const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  beforeLoad: () => {
    throw redirect({ to: paths.settingsWorkspace } as never)
  },
})

const settingsTab = (tab: SettingsTab) =>
  createRoute({
    getParentRoute: () => rootRoute,
    path: `/settings/${tab}`,
    component: () => <SettingsPage tab={tab} />,
  })

export const routeTree = rootRoute.addChildren([
  homeRoute,
  projectsRoute,
  timelineRoute,
  projectRoute,
  documentsRoute,
  documentRoute,
  teamsRoute,
  teamRoute,
  listRoute,
  boardRoute,
  reportedRoute,
  epicsRoute,
  sprintsRoute,
  sprintRoute,
  currentSprintRoute,
  atWorkRoute,
  waitingRoute,
  inboxRoute,
  viewRoute,
  issueRoute,
  reportRoute,
  settingsRoute,
  settingsTab('workspace'),
  settingsTab('statuses'),
  settingsTab('labels'),
  settingsTab('projects'),
  settingsTab('agents'),
])
