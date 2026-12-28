// `/projects`: the portfolio — each project's outcome, lead, teams, phase,
// reported health, target date and work-only progress, filtered by phase,
// team, health and words, with archived projects in their own closed area.
// `/projects/timeline`: the same portfolio and filters against the calendar.
// `/projects/<id>`: one project's outcome, facts, latest update, milestones,
// scoped links to its epics, stories and work items, the saved views filtered
// to exactly it, and its description. Phase and health are what people say:
// nothing here derives one from progress, and an unset one reads as unset. The
// project page is the shell's project scope (new issues, sidebar links); the
// portfolio clears it.
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { ArchiveRestore, ArrowRight, Bookmark, CalendarRange, CheckCircle2, ChevronRight, Columns3, Layers, List, Pencil, Plus, Settings } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { timelineMarkersQuery } from '../../api/project-planning'
import { projectsQuery, useProjectMutations } from '../../api/queries'
import type { IssueType, ProjectPhase } from '../../api/tracker'
import { useText } from '../../i18n'
import { WORK_ITEM_TYPES } from '../../model/issues'
import { listHref, paths, validatePortfolioSearch, type PortfolioSearch } from '../../routes/paths'
import { ActionError, Badge, Button, cn, EmptyState, HrefLink, LinkButton, Loading, LoadFailed, Markdown, Notice, Section, SelectInput, TextInput, useDocumentTitle } from '../../ui'
import { FILTER_INPUT_ID } from '../issues/filter-bar'
import { CreateProjectDialog, EditProjectDialog, PHASE_TEXT, ProjectSwatch } from '../issues/projects'
import { SaveViewDialog } from '../issues/save-view-dialog'
import { useReference } from '../issues/use-reference'
import { ProgressBar, TypeIcon } from '../issues/visuals'
import { useToday } from '../sprints/sprint-ui'
import { setUi } from '../ui-state'
import { formatCalendarDay } from './milestone-rules'
import { MilestonesSection } from './milestones-section'
import { LeadName, TeamLinks, TeamNames } from './ownership'
import { ProjectDocumentsSection } from './project-documents'
import { changePortfolioSearch, HEALTH_FILTERS, isPastTarget, matchesProject, orderProjects, PHASE_FILTERS, portfolioFilter, projectViews, readProjects, type ProjectFilter, type ProjectSummary } from './project-rules'
import { ProjectTabs } from './project-tabs'
import { ProjectTimeline } from './project-timeline'
import { HEALTH_TEXT, HealthAction, ProjectUpdates, UpdateComposer } from './project-updates'

const PHASE_TONE: Record<ProjectPhase, string> = {
  planned: 'bg-stone-100 text-stone-600 ring-stone-200',
  active: 'bg-accent-soft text-accent-strong ring-accent-line',
  completed: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
}

function PhaseBadge({ phase }: { phase: ProjectPhase | null }) {
  const { t } = useText()
  if (!phase) return <span className="text-xs text-stone-500">{t(PHASE_TEXT.none)}</span>
  return (
    <span className={cn('inline-flex h-5 shrink-0 items-center gap-1 rounded-full px-2 text-[11px] font-medium whitespace-nowrap ring-1 ring-inset', PHASE_TONE[phase])}>
      {phase === 'completed' ? <CheckCircle2 aria-hidden className="size-3" /> : null}
      {t(PHASE_TEXT[phase])}
    </span>
  )
}

/** The target with its year, as a calendar day (no timezone shift); a missed one says so in words. */
function TargetDate({ project }: { project: ProjectSummary }) {
  const { t, locale } = useText()
  const today = useToday()
  if (!project.targetDate) return <span className="text-xs text-stone-500">{t('tracker.project.noTarget')}</span>
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${project.targetDate}T00:00:00Z`))
  const past = isPastTarget(project, today)
  return (
    <time dateTime={project.targetDate} className={cn('text-xs tabular-nums', past ? 'font-medium text-busy-ink' : 'text-stone-600')}>
      {t(past ? 'tracker.project.targetPassed' : 'tracker.project.target', { date })}
    </time>
  )
}

const SEARCH_DEBOUNCE_MS = 250

/** The list, or the same projects on a calendar. Filters and period live in the URL, so switching between the two, sharing and Back keep them. */
export function ProjectsPage({ timeline = false }: { timeline?: boolean }) {
  const { t } = useText()
  const navigate = useNavigate()
  const { teams } = useReference()
  const query = useQuery({ ...projectsQuery, select: readProjects })
  // Read beside the projects, once for every row.
  const markers = useQuery({ ...timelineMarkersQuery, enabled: timeline })
  const path = timeline ? paths.timeline : paths.projects
  // The loose read also returns parameters the route dropped as invalid.
  const raw: Record<string, unknown> = useSearch({ strict: false })
  const search = useMemo(() => validatePortfolioSearch(raw), [raw])
  // Typed words narrow at once and reach the URL when typing settles; an outside change (Back, a link, clear) resets the box.
  const [words, setWords] = useState(search.q ?? '')
  useEffect(() => setWords(search.q ?? ''), [search.q])
  const setSearch = useCallback(
    (patch: PortfolioSearch) => void navigate({ to: path, search: changePortfolioSearch(search, { q: words, ...patch }), replace: true, resetScroll: false } as never),
    [navigate, path, search, words]
  )
  useEffect(() => {
    if (words === (search.q ?? '')) return
    const timer = setTimeout(() => setSearch({}), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [words, search.q, setSearch])
  const filter: ProjectFilter = { ...portfolioFilter(search), query: words }
  const layoutHref = (to: string) => {
    const query = new URLSearchParams(changePortfolioSearch(search, { q: words }) as Record<string, string>).toString()
    return query ? `${to}?${query}` : to
  }
  const [creating, setCreating] = useState(false)
  useDocumentTitle(timeline ? `${t('tracker.nav.projectTimeline')} · ${t('tracker.project.sidebar')}` : t('tracker.project.sidebar'))
  const teamScope = teams.find((team) => team.id === filter.team && !team.archived)?.id ?? null
  useEffect(() => {
    setUi({ scope: null, teamScope })
    return () => setUi({ teamScope: null })
  }, [teamScope])

  const ordered = orderProjects(query.data ?? [])
  const active = ordered.filter((project) => !project.archived)
  const shown = active.filter((project) => matchesProject(project, filter))
  const archived = ordered.filter((project) => project.archived && matchesProject(project, filter))
  // An archived team is offered only while a project still names it.
  const filterTeams = teams.filter((team) => !team.archived || team.id === filter.team || ordered.some((project) => project.teamIds.includes(team.id)))

  /** The matching projects drawn by `render`, or why there are none; archived ones stay closed below. */
  const results = (render: (projects: readonly ProjectSummary[]) => ReactNode) => (
    <>
      {active.length === 0 ? (
        <EmptyState
          icon={<Layers />}
          title={t('tracker.project.portfolioEmptyTitle')}
          body={t('tracker.project.portfolioEmptyBody')}
          action={
            <Button tone="primary" icon={<Plus />} onClick={() => setCreating(true)}>
              {t('tracker.project.createTitle')}
            </Button>
          }
        />
      ) : shown.length === 0 ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-stone-300 bg-white px-4 py-4 text-sm text-stone-500">
          <p>{t('tracker.project.noneMatch')}</p>
          <Button
            size="sm"
            onClick={() => {
              setWords('')
              setSearch({ phase: undefined, team: undefined, health: undefined, q: undefined })
            }}
          >
            {t('tracker.filter.clear')}
          </Button>
        </div>
      ) : (
        render(shown)
      )}
      {archived.length > 0 ? (
        <details className="group pt-2">
          <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-1 rounded pr-2 text-xs font-medium text-stone-500 hover:text-stone-900 md:min-h-8 [&::-webkit-details-marker]:hidden">
            <ChevronRight aria-hidden className="size-3.5 transition-transform group-open:rotate-90" />
            {t('tracker.project.archivedCount', { count: archived.length })}
          </summary>
          <div className="mt-2">{render(archived)}</div>
        </details>
      ) : null}
    </>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-white px-4 sm:px-6">
        <Layers aria-hidden className="size-4 shrink-0 text-stone-400" />
        <h1 className="min-w-0 truncate text-[15px] font-semibold text-stone-900">{t('tracker.project.sidebar')}</h1>
        <div className="ml-auto flex items-center gap-1.5">
          <LinkButton href={paths.settingsProjects} tone="ghost" size="sm" icon={<Settings />} title={t('tracker.project.manage')}>
            <span className="max-sm:sr-only">{t('tracker.project.manage')}</span>
          </LinkButton>
          <Button tone="primary" size="sm" icon={<Plus />} onClick={() => setCreating(true)}>
            {t('tracker.project.createTitle')}
          </Button>
        </div>
      </header>
      <nav aria-label={t('tracker.timeline.views')} className="flex min-h-10 shrink-0 items-stretch gap-4 border-b border-line bg-white px-4 text-[13px] whitespace-nowrap sm:px-6">
        <LayoutTab href={layoutHref(paths.projects)} current={!timeline} icon={<List />} title={t('tracker.list.layoutList')} />
        <LayoutTab href={layoutHref(paths.timeline)} current={timeline} icon={<CalendarRange />} title={t('tracker.nav.projectTimeline')} />
      </nav>
      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={query.isFetching || markers.isFetching || undefined}>
        <div className={cn('mx-auto space-y-4 px-4 py-6 sm:px-6', timeline ? 'max-w-7xl' : 'max-w-5xl')}>
          {!query.data ? (
            query.isError ? (
              <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
            ) : (
              <Loading />
            )
          ) : (
            <UpdateComposer projects={query.data}>
              {query.isError ? <ActionError error={query.error} /> : null}
              {query.data.length > 0 ? (
                <div className="flex flex-col gap-3">
                  <div role="group" aria-label={t('tracker.project.filterPhase')} className="flex max-w-full items-center gap-0.5 self-start overflow-x-auto rounded-md bg-stone-100 p-0.5">
                    {PHASE_FILTERS.map((value) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={filter.phase === value}
                        onClick={() => setSearch({ phase: value })}
                        className={cn(
                          'h-9 shrink-0 rounded px-2.5 text-xs whitespace-nowrap focus-visible:-outline-offset-2 md:h-7',
                          filter.phase === value ? 'bg-white font-medium text-stone-900 shadow-xs' : 'text-stone-600 hover:text-stone-900'
                        )}
                      >
                        {value === 'all' ? t('tracker.project.filterAll') : t(PHASE_TEXT[value])}
                        {/* How many rows this phase would show with the other filters as they are. */}
                        <span className="ml-1.5 text-stone-500 tabular-nums">{active.filter((project) => matchesProject(project, { ...filter, phase: value })).length}</span>
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1fr)_11rem_11rem]">
                    <div className="col-span-2 sm:col-span-1">
                      <TextInput
                        id={FILTER_INPUT_ID}
                        type="search"
                        aria-label={t('tracker.project.search')}
                        placeholder={t('tracker.project.search')}
                        value={words}
                        onChange={(event) => setWords(event.target.value)}
                      />
                    </div>
                    <SelectInput aria-label={t('tracker.filter.team')} value={filter.team} onChange={(event) => setSearch({ team: event.target.value })}>
                      <option value="all">{t('tracker.project.allTeams')}</option>
                      {filterTeams.map((team) => (
                        <option key={team.id} value={team.id}>
                          {team.archived ? `${team.name} (${t('tracker.project.archived')})` : team.name}
                        </option>
                      ))}
                      <option value="none">{t('tracker.project.noTeams')}</option>
                      {/* A link can name a team that is gone; say so instead of showing "All teams". */}
                      {filter.team !== 'all' && filter.team !== 'none' && !teams.some((team) => team.id === filter.team) ? <option value={filter.team}>{t('tracker.team.unknown')}</option> : null}
                    </SelectInput>
                    <SelectInput aria-label={t('tracker.project.filterHealth')} value={filter.health} onChange={(event) => setSearch({ health: event.target.value })}>
                      {HEALTH_FILTERS.map((value) => (
                        <option key={value} value={value}>
                          {t(value === 'all' ? 'tracker.project.allHealth' : HEALTH_TEXT[value])}
                        </option>
                      ))}
                    </SelectInput>
                  </div>
                </div>
              ) : null}
              {timeline && query.data.length > 0 ? (
                <ProjectTimeline
                  scale={search.scale ?? 'month'}
                  month={search.date?.slice(0, 7)}
                  onScale={(scale) => setSearch({ scale: scale === 'month' ? undefined : scale })}
                  onMonth={(month) => setSearch({ date: month && `${month}-01` })}
                  markers={markers}
                >
                  {results}
                </ProjectTimeline>
              ) : (
                results((projects) => <ProjectList projects={projects} />)
              )}
            </UpdateComposer>
          )}
        </div>
      </div>
      <CreateProjectDialog open={creating} onOpenChange={setCreating} onCreated={(project) => void navigate({ to: paths.project(project.id) } as never)} />
    </div>
  )
}

function LayoutTab({ href, current, icon, title }: { href: string; current: boolean; icon: ReactNode; title: string }) {
  return (
    <HrefLink
      href={href}
      aria-current={current ? 'page' : undefined}
      className={cn('flex shrink-0 items-center gap-1.5 border-b-2 py-2 [&_svg]:size-4', current ? 'border-accent font-medium text-accent-strong' : 'border-transparent text-stone-600 hover:text-stone-900')}
    >
      <span aria-hidden className="contents">
        {icon}
      </span>
      {title}
    </HrefLink>
  )
}

function ProjectList({ projects }: { projects: readonly ProjectSummary[] }) {
  const { t } = useText()
  return (
    <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-line bg-white">
      {projects.map((project) => (
        <li
          key={project.id}
          className={cn('relative flex flex-col gap-2 px-4 py-3 lg:grid lg:grid-cols-[minmax(0,1fr)_9rem_9.5rem_8.5rem] lg:items-center lg:gap-4', project.archived ? 'bg-stone-50/60' : 'hover:bg-stone-50')}
        >
          <div className="flex min-w-0 gap-2.5">
            <ProjectSwatch color={project.color} className="mt-1.5" />
            <div className="min-w-0 flex-1">
              {/* The health button sits above the stretched link. */}
              <HrefLink href={paths.project(project.id)} className={cn('text-sm font-medium break-words after:absolute after:inset-0', project.archived ? 'text-stone-600' : 'text-stone-900')}>
                {project.name}
              </HrefLink>
              {project.outcome ? <p className="mt-0.5 line-clamp-2 text-[13px] break-words text-stone-600">{project.outcome}</p> : null}
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <LeadName lead={project.lead} labelled />
                <TeamNames teamIds={project.teamIds} />
              </div>
            </div>
          </div>
          {/* One wrapping line under the name on narrow screens, three columns from `lg`. */}
          <div className="ml-5 flex flex-wrap items-center gap-x-4 gap-y-1.5 lg:contents">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 lg:flex-col lg:items-start">
              <PhaseBadge phase={project.phase} />
              <HealthAction project={project} />
            </div>
            <TargetDate project={project} />
            {project.progress && project.progress.total > 0 ? (
              <ProgressBar progress={project.progress} />
            ) : (
              <span className="text-xs text-stone-500">{t(project.progress ? 'tracker.project.noWork' : 'tracker.project.progressUnavailable')}</span>
            )}
          </div>
        </li>
      ))}
    </ul>
  )
}

export function ProjectPage({ projectId }: { projectId: string }) {
  const { t } = useText()
  const query = useQuery({ ...projectsQuery, select: readProjects })
  const project = query.data?.find((candidate) => candidate.id === projectId)
  const scope = project?.id ?? null
  useDocumentTitle(project ? `${project.name} · ${t('tracker.project.sidebar')}` : t('tracker.project.sidebar'))
  useEffect(() => setUi({ scope }), [scope])

  // Keyed, so an open dialog or a failed write never carries over to another project.
  if (project) return <ProjectDetail key={project.id} project={project} refreshError={query.isError ? query.error : undefined} />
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

function ProjectDetail({ project, refreshError }: { project: ProjectSummary; refreshError: unknown }) {
  const { t, locale } = useText()
  const { me, views } = useReference()
  const { update } = useProjectMutations()
  const [editing, setEditing] = useState(false)
  const [savingView, setSavingView] = useState(false)
  const ownViews = projectViews(views, project.id)
  const { progress } = project
  const openWork = progress ? progress.total - progress.completed : 0
  const newIssue = (type?: IssueType) => setUi({ newIssue: { type, projectId: project.id } })

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-white px-4 sm:px-6">
        <HrefLink href={paths.projects} className="shrink-0 rounded text-[13px] text-stone-500 hover:text-stone-900 hover:underline">
          {t('tracker.project.sidebar')}
        </HrefLink>
        <ChevronRight aria-hidden className="size-3.5 shrink-0 text-stone-400" />
        <ProjectSwatch color={project.color} />
        <h1 className="min-w-0 truncate text-[15px] font-semibold text-stone-900" title={project.name}>
          {project.name}
        </h1>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button size="sm" icon={<Pencil />} onClick={() => setEditing(true)} title={t('tracker.project.editTitle')}>
            <span className="max-sm:sr-only">{t('tracker.project.editTitle')}</span>
          </Button>
          {project.archived ? null : (
            <Button tone="primary" size="sm" icon={<Plus />} onClick={() => newIssue()} title={t('tracker.nav.newIssue')}>
              <span className="max-sm:sr-only">{t('tracker.nav.newIssue')}</span>
            </Button>
          )}
        </div>
      </header>
      <ProjectTabs projectId={project.id} current="overview" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
          {refreshError ? <ActionError error={refreshError} className="mb-6" /> : null}
          {project.archived ? (
            <Notice
              className="mb-6"
              title={t('tracker.project.archivedTitle')}
              actions={
                me.isAdmin ? (
                  <Button size="sm" icon={<ArchiveRestore />} loading={update.isPending} onClick={() => update.mutate({ id: project.id, input: { archived: false } })}>
                    {t('tracker.settings.unarchiveProject')}
                  </Button>
                ) : undefined
              }
            >
              {t('tracker.project.archivedBody')}
            </Notice>
          ) : null}
          {update.error ? <ActionError error={update.error} className="mb-6" /> : null}

          <Section title={t('tracker.project.outcome')}>
            {project.outcome ? (
              <p className="max-w-prose text-base leading-relaxed break-words whitespace-pre-wrap text-stone-800">{project.outcome}</p>
            ) : (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-stone-500">
                <p>{t('tracker.project.noOutcome')}</p>
                {project.archived ? null : (
                  <Button size="sm" onClick={() => setEditing(true)}>
                    {t('tracker.project.addOutcome')}
                  </Button>
                )}
              </div>
            )}
            <dl className="mt-5 grid gap-x-6 gap-y-4 rounded-lg border border-line bg-white px-4 py-4 sm:grid-cols-2 lg:grid-cols-4">
              <Fact label={t('tracker.project.phase')}>
                <PhaseBadge phase={project.phase} />
              </Fact>
              <Fact label={t('tracker.project.startDate')}>
                {project.startDate ? (
                  <time dateTime={project.startDate} className="text-xs text-stone-600 tabular-nums">
                    {formatCalendarDay(project.startDate, locale)}
                  </time>
                ) : (
                  <span className="text-xs text-stone-500">{t('tracker.project.noStart')}</span>
                )}
              </Fact>
              <Fact label={t('tracker.project.targetDate')}>
                <TargetDate project={project} />
              </Fact>
              <Fact label={t('tracker.project.lead')}>
                <LeadName lead={project.lead} />
              </Fact>
              <Fact label={t('tracker.hierarchy.progress')} className="sm:col-span-2">
                {progress && progress.total > 0 ? (
                  <>
                    <ProgressBar progress={progress} className="w-full [&>[role=progressbar]]:flex-1" />
                    {progress.points.total > 0 ? (
                      <p className="mt-1 text-xs text-stone-600 tabular-nums">{t('tracker.project.pointsDone', { completed: progress.points.completed, total: progress.points.total })}</p>
                    ) : null}
                  </>
                ) : (
                  <span className="text-xs text-stone-500">{t(progress ? 'tracker.project.noWork' : 'tracker.project.progressUnavailable')}</span>
                )}
                {progress ? <p className="mt-1 text-xs text-stone-500">{t('tracker.project.progressHint')}</p> : null}
              </Fact>
              <Fact label={t('tracker.project.teams')} className="sm:col-span-2">
                <TeamLinks teamIds={project.teamIds} />
              </Fact>
            </dl>
            {/* The phase and the count are separate facts; where they disagree, say so and leave the decision to people. */}
            {project.phase === 'completed' && openWork > 0 ? (
              <p className="mt-2 text-xs text-busy-ink">{t('tracker.project.completedWithOpenWork', { count: openWork })}</p>
            ) : project.phase !== 'completed' && !project.archived && progress && progress.total > 0 && openWork === 0 ? (
              <p className="mt-2 text-xs text-stone-600">{t('tracker.project.allWorkDone')}</p>
            ) : null}
          </Section>

          <UpdateComposer projects={[project]}>
            <ProjectUpdates project={project} />
          </UpdateComposer>

          <MilestonesSection projectId={project.id} archived={project.archived} />

          <ProjectDocumentsSection projectId={project.id} archived={project.archived} />

          <Section title={t('tracker.project.contents')}>
            <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-line bg-white">
              <WorkRow
                type="epic"
                title={t('tracker.nav.epics')}
                lead={t('tracker.project.epicsLead')}
                href={listHref(paths.epics, { project: project.id })}
                createLabel={t('tracker.epics.newEpic')}
                onCreate={project.archived ? undefined : () => newIssue('epic')}
              />
              <WorkRow
                type="story"
                title={t('tracker.hierarchy.stories')}
                lead={t('tracker.project.storiesLead')}
                href={listHref(paths.issues, { filter: { type: ['story'] }, project: project.id })}
                createLabel={t('tracker.project.newStory')}
                onCreate={project.archived ? undefined : () => newIssue('story')}
              />
              <WorkRow
                type="task"
                title={t('tracker.hierarchy.workItems')}
                lead={t('tracker.project.workItemsLead')}
                href={listHref(paths.issues, { filter: { type: [...WORK_ITEM_TYPES] }, project: project.id })}
                createLabel={t('tracker.nav.newIssue')}
                onCreate={project.archived ? undefined : () => newIssue('task')}
              />
            </ul>
          </Section>

          <Section
            title={t('tracker.project.views')}
            lead={t('tracker.project.viewsLead')}
            actions={
              <Button size="sm" icon={<Bookmark />} onClick={() => setSavingView(true)}>
                {t('tracker.view.saveAs')}
              </Button>
            }
          >
            {ownViews.length === 0 ? (
              <p className="rounded-lg border border-dashed border-stone-300 bg-white px-4 py-4 text-sm text-stone-500">{t('tracker.project.viewsEmpty')}</p>
            ) : (
              <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-line bg-white">
                {ownViews.map((view) => (
                  <li key={view.id}>
                    <HrefLink href={paths.view(view.id)} className="flex min-h-11 items-center gap-2.5 px-4 py-2 text-sm text-stone-800 hover:bg-stone-50 focus-visible:-outline-offset-2">
                      {view.layout === 'board' ? <Columns3 aria-hidden className="size-4 shrink-0 text-stone-400" /> : <List aria-hidden className="size-4 shrink-0 text-stone-400" />}
                      <span className="min-w-0 flex-1 truncate">{view.name}</span>
                      {view.shared ? <Badge>{t('tracker.view.shared')}</Badge> : null}
                    </HrefLink>
                  </li>
                ))}
              </ul>
            )}
          </Section>

          {project.description ? (
            <Section title={t('tracker.issue.description')}>
              <Markdown source={project.description} className="max-w-prose break-words" />
            </Section>
          ) : null}
        </div>
      </div>
      <EditProjectDialog project={project} open={editing} onOpenChange={setEditing} />
      <SaveViewDialog open={savingView} onOpenChange={setSavingView} filter={{ project: [project.id] }} sort="updated" layout="list" groupBy="none" />
    </div>
  )
}

function Fact({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div className={cn('min-w-0', className)}>
      <dt className="text-xs font-medium text-stone-500">{label}</dt>
      <dd className="mt-1.5">{children}</dd>
    </div>
  )
}

/** A link to this project's issues of one level, with a create button of that level (none while archived). */
function WorkRow({ type, title, lead, href, createLabel, onCreate }: { type: IssueType; title: string; lead: string; href: string; createLabel: string; onCreate?: () => void }) {
  return (
    <li className="flex items-center gap-2 pr-3 hover:bg-stone-50">
      <HrefLink href={href} className="group flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 focus-visible:-outline-offset-2">
        <TypeIcon type={type} className="size-4" />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1 text-sm font-medium text-stone-900">
            {title}
            <ArrowRight aria-hidden className="size-3.5 text-stone-400 group-hover:text-stone-700" />
          </span>
          <span className="block text-xs text-stone-500">{lead}</span>
        </span>
      </HrefLink>
      {onCreate ? (
        <Button size="sm" tone="ghost" icon={<Plus />} onClick={onCreate} title={createLabel}>
          <span className="max-sm:sr-only">{createLabel}</span>
        </Button>
      ) : null}
    </li>
  )
}
