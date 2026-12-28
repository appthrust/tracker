// App frame: a Linear-style sidebar (workspace, home, inbox with its count,
// issues, board, epics, sprints and the built-in "Current sprint" view, the built-in
// agent views "Agents at work" and "Waiting for people", report, the built-in
// "Reported by me" view with its open count, projects, saved views,
// settings, keyboard hint, language, app switcher, the signed-in person)
// beside the page, plus the overlays every page shares (new issue, command
// palette, toasts) and the global keys: C, Shift+R, ⌘/Ctrl+K, `/`, G then S
// (the active sprint, else the sprints overview), G then I (the inbox) and E
// (estimate the selected or focused issues).
// The issues, board, epics and reported links keep the current project
// scope; a project in the sidebar scopes the list, board or epics overview to it.
import { AppSwitcher } from '@appthrust/app-launcher'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { Bookmark, Bot, Box, Bug, ChartGantt, Check, ChevronDown, Columns3, Hand, History, House, Inbox, Languages, Layers, Menu, Plus, Search, Settings, SquareKanban, UserRound, UserRoundPen, Users, Zap } from 'lucide-react'
import { Dialog as Drawer } from 'radix-ui'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { issueGroupsQuery } from '../api/issue-groups'
import { inboxQuery, sprintsQuery } from '../api/queries'
import type { Filter, ViewLayout } from '../api/tracker'
import { FILTER_INPUT_ID } from '../features/issues/filter-bar'
import { NewIssueDialog } from '../features/issues/new-issue-dialog'
import { CreateProjectDialog, ProjectSwatch } from '../features/issues/projects'
import { CommandPalette } from '../features/palette/command-palette'
import { SprintIcon } from '../features/sprints/sprint-ui'
import { commandTargets, insideOverlay, isPlainShortcut, isTypingTarget, setUi, sharedProjectId, uiStore, useUi } from '../features/ui-state'
import { setLanguage, useText } from '../i18n'
import { listHref, paths } from '../routes/paths'
import { teamNavigation } from '../routes/team-navigation'
import { openTeamSearch, RecentIssues, Shortcuts, TeamRow, WorkspaceMenu } from './team-navigation'
import { Avatar, cn, Dialog, HrefLink, Kbd, Toaster } from '../ui'
import { useSession } from './use-session'

const NAV_LINK = 'sidebar-link'
const NAV_ACTIVE = { className: 'sidebar-current' }
const TOOL = 'sidebar-tool'
const HINT = 'ml-auto hidden shrink-0 border-none bg-transparent px-0 text-stone-500 md:inline-flex'

/** Group visibility is local to this sidebar; a collapsed group keeps its header actions available. */
function SidebarGroup({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(true)
  const id = useId()
  return (
    <div className="shrink-0">
      <div className="mb-0.5 flex items-center gap-1">
        <button
          type="button"
          aria-controls={id}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="flex min-h-8 flex-1 items-center gap-1 rounded-md px-2 text-xs font-semibold text-stone-500 hover:text-stone-900 md:min-h-6"
        >
          {title}
          <ChevronDown aria-hidden className={cn('size-3.5 transition-transform', !open && '-rotate-90')} />
        </button>
        {action}
      </div>
      <div id={id} hidden={!open} className="space-y-px">{children}</div>
    </div>
  )
}
/** The open issues the caller reported; the sidebar only counts them. */
const REPORTED_OPEN: Filter = { reporter: ['me'], category: ['backlog', 'unstarted', 'started'] }
/** G → I/S and O → T share the same sequence window. */
const SEQUENCE_MS = 1200

function useGlobalKeys() {
  const navigate = useNavigate()
  const client = useQueryClient()
  useEffect(() => {
    let prefix = ''
    let expires = 0
    const onKeyDown = (event: KeyboardEvent) => {
      const previous = Date.now() < expires ? prefix : ''
      prefix = ''
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setUi((state) => ({ palette: !state.palette, paletteStart: 'root' }))
        return
      }
      if (uiStore.state.palette || uiStore.state.newIssue) return
      // Shift is part of Shift+R, so only typing, overlays and other modifiers are excluded.
      const shiftR = event.shiftKey && (event.key === 'R' || event.key === 'r') && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing
      if (shiftR && !event.defaultPrevented && !isTypingTarget(event.target) && !insideOverlay(event.target)) {
        event.preventDefault()
        void navigate({ to: paths.report } as never)
        return
      }
      if (!isPlainShortcut(event)) return
      if (event.shiftKey && event.key.toLowerCase() === 'm' && sharedProjectId(commandTargets(uiStore.state))) {
        event.preventDefault()
        setUi({ palette: true, paletteStart: 'milestone' })
        return
      }
      // Letters are plain keys only; `/` may need Shift on some layouts.
      const key = event.shiftKey ? '' : event.key.toLowerCase()
      if (key === 't' && previous === 'o') {
        event.preventDefault()
        openTeamSearch()
        return
      }
      if (key === 'i' && previous === 'g') {
        event.preventDefault()
        void navigate({ to: paths.inbox } as never)
        return
      }
      if (key === 's' && previous === 'g') {
        event.preventDefault()
        // The active sprint's page; without one, the overview where a sprint is started.
        void client.fetchQuery(sprintsQuery).then(
          (sprints) => {
            const active = sprints.find((sprint) => sprint.state === 'active')
            void navigate({ to: active ? paths.sprint(active.id) : paths.sprints } as never)
          },
          () => void navigate({ to: paths.sprints } as never)
        )
        return
      }
      if (key === 'g' || (key === 'o' && !(event.target as Element)?.closest('[data-inbox-key]'))) {
        prefix = key
        expires = Date.now() + SEQUENCE_MS
      }
      if (key === 'c') {
        event.preventDefault()
        setUi({ newIssue: {} })
      } else if (key === 'e' && commandTargets(uiStore.state).length > 0) {
        event.preventDefault()
        setUi({ palette: true, paletteStart: 'estimate' })
      } else if (event.key === '/') {
        const input = document.getElementById(FILTER_INPUT_ID)
        if (input) {
          event.preventDefault()
          const details = input.closest('details')
          if (details) details.open = true
          input.focus()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [navigate, client])
}

export function Shell({ children }: { children: ReactNode }) {
  const { t, language } = useText()
  const { me, workspace, views, activeProjects, activeTeams } = useSession()
  const joined = activeTeams.filter((team) => team.joined)
  const [menuOpen, setMenuOpen] = useState(false)
  const [narrow] = useState(() => window.matchMedia('(width < 48rem)'))
  const [mobile, setMobile] = useState(narrow.matches)
  useEffect(() => {
    const resize = () => { setMobile(narrow.matches); setMenuOpen(false) }
    narrow.addEventListener('change', resize)
    return () => narrow.removeEventListener('change', resize)
  }, [narrow])
  const [creatingProject, setCreatingProject] = useState(false)
  const navigate = useNavigate()
  const scope = useUi((state) => state.scope)
  const reportedOpenCount = useQuery(issueGroupsQuery(REPORTED_OPEN, 'status')).data?.reduce((sum, group) => sum + group.count, 0)
  const activeSprint = useQuery(sprintsQuery).data?.find((sprint) => sprint.state === 'active')
  const inboxCount = useQuery(inboxQuery).data?.length
  const [overlay, setOverlay] = useState<'recent' | 'shortcuts' | 'account' | null>(null)
  const { pathname, search } = useRouterState({ select: (state) => state.location })
  const [lastLayout, setLastLayout] = useState<ViewLayout>('board')
  const navigation = teamNavigation(pathname, search, lastLayout)
  useEffect(() => setLastLayout(navigation.layout), [navigation.layout])
  const joinedScope = joined.some((team) => team.id === navigation.teamId)
  const teamFilter = navigation.area === 'issues' && navigation.teamId ? { team: [navigation.teamId] } : undefined
  const closeMenu = () => setMenuOpen(false)
  const shortcuts = () => { closeMenu(); setOverlay('shortcuts') }
  // A project in the sidebar scopes the board, the epics overview or "Reported by me" while it is open, else the list.
  const listPath = pathname === paths.board || pathname === paths.reported || pathname === paths.epics ? pathname : paths.issues
  const onList = pathname === listPath
  useGlobalKeys()

  const sidebar = (
    <div className="flex h-full min-h-0 flex-col font-sans">
      <WorkspaceMenu workspace={workspace} close={closeMenu} shortcuts={shortcuts} />
      <nav aria-label={t('tracker.nav.label')} className="sidebar-scroll relative flex min-h-0 flex-1 flex-col gap-3 overflow-x-hidden overflow-y-auto overscroll-contain pt-0.5 pb-3">
        <div className="shrink-0 space-y-px">
          <HrefLink href={listHref(navigation.issuePath, { filter: { assignee: ['me'] } })} className={cn(NAV_LINK, navigation.myIssues && 'sidebar-current')} aria-current={navigation.myIssues ? 'page' : undefined} onClick={closeMenu}>
            <UserRound aria-hidden />{t('tracker.nav.myIssues')}
          </HrefLink>
          <button type="button" className={cn(NAV_LINK, 'w-full')} onClick={() => { closeMenu(); setOverlay('recent') }}>
            <History aria-hidden />{t('tracker.nav.recent')}
          </button>
          <HrefLink href={paths.inbox} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <Inbox aria-hidden />
            <span className="truncate">{t('tracker.nav.inbox')}</span>
            {inboxCount ? (
              <span className="ml-auto min-w-5 rounded-full bg-accent px-1.5 text-center text-[11px] leading-5 font-medium text-white tabular-nums" title={t('tracker.inbox.count', { count: inboxCount })}>
                <span className="sr-only">{t('tracker.inbox.count', { count: inboxCount })}</span>
                <span aria-hidden>{inboxCount}</span>
              </span>
            ) : (
              <Kbd className={HINT}>G I</Kbd>
            )}
          </HrefLink>
        </div>
        <SidebarGroup title={t('tracker.settings.workspace')}>
          <HrefLink href={navigation.issuePath} className={cn(NAV_LINK, navigation.area === 'issues' && !joinedScope && !navigation.myIssues && 'sidebar-current')} onClick={closeMenu}>
            <Layers aria-hidden />{t('tracker.nav.issues')}
          </HrefLink>
          <HrefLink href={paths.projects} className={cn(NAV_LINK, pathname === paths.projects && !joinedScope && 'sidebar-current')} onClick={closeMenu}>
            <Box aria-hidden />{t('tracker.project.sidebar')}
          </HrefLink>
          <HrefLink href={paths.teams} className={NAV_LINK} activeProps={NAV_ACTIVE} onClick={closeMenu}>
            <Users aria-hidden />{t('tracker.team.plural')}
          </HrefLink>
        </SidebarGroup>
        {activeTeams.length ? (
          <SidebarGroup title={t('tracker.nav.teamWork')} action={
            <button type="button" onClick={() => { closeMenu(); openTeamSearch() }} aria-label={t('tracker.teams.search')} title={t('tracker.teams.search')} className="flex min-h-7 items-center gap-0.5 rounded-md px-1 hover:bg-stone-200/60">
              <Kbd>O</Kbd><Kbd>T</Kbd>
            </button>
          }>
            {joined.map((team, index) => (
              <TeamRow key={team.id} team={team} navigation={navigation} initiallyOpen={index < 2} close={closeMenu} />
            ))}
            {!joined.length ? <HrefLink href={paths.teams} className={NAV_LINK} onClick={closeMenu}><Plus aria-hidden />{t('tracker.nav.browseTeams')}</HrefLink> : null}
          </SidebarGroup>
        ) : null}
        <SidebarGroup title={t('tracker.nav.more')}>
          <HrefLink href={paths.home} className={NAV_LINK} activeProps={NAV_ACTIVE} onClick={closeMenu}>
            <House aria-hidden />{t('tracker.nav.home')}
          </HrefLink>
          <HrefLink href={paths.timeline} className={cn(NAV_LINK, pathname === paths.timeline && !joinedScope && 'sidebar-current')} onClick={closeMenu}>
            <ChartGantt aria-hidden />{t('tracker.nav.projectTimeline')}
          </HrefLink>
          <HrefLink href={listHref(paths.board, { project: scope, filter: teamFilter })} activeProps={{ 'aria-current': undefined }} className={NAV_LINK} onClick={closeMenu}>
            <Columns3 aria-hidden />
            {t('tracker.nav.board')}
          </HrefLink>
          <HrefLink href={listHref(paths.epics, { project: scope })} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <Zap aria-hidden />
            {t('tracker.nav.epics')}
          </HrefLink>
          <HrefLink href={paths.sprints} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ exact: false, includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <SprintIcon />
            {t('tracker.nav.sprints')}
            <Kbd className={HINT}>G S</Kbd>
          </HrefLink>
          <HrefLink href={paths.currentSprint} className={cn(NAV_LINK, pathname === paths.currentSprint && !joinedScope && 'sidebar-current')} onClick={closeMenu}>
            <SquareKanban aria-hidden />
            <span className="truncate">{t('tracker.nav.currentSprint')}</span>
            {activeSprint ? <span className="ml-auto max-w-[36%] truncate text-xs text-stone-500" title={activeSprint.name}>{activeSprint.name}</span> : null}
          </HrefLink>
          <HrefLink href={paths.report} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <Bug aria-hidden />
            {t('tracker.nav.report')}
            <Kbd className={HINT}>⇧R</Kbd>
          </HrefLink>
          <HrefLink href={listHref(paths.reported, { project: scope })} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <UserRoundPen aria-hidden />
            <span className="truncate">{t('tracker.nav.reported')}</span>
            {reportedOpenCount !== undefined ? (
              <span className="sidebar-count" title={t('tracker.project.openCount', { count: reportedOpenCount })}>
                <span className="sr-only">{t('tracker.project.openCount', { count: reportedOpenCount })}</span>
                <span aria-hidden>{reportedOpenCount}</span>
              </span>
            ) : null}
          </HrefLink>
        </SidebarGroup>
        <SidebarGroup
          title={t('tracker.nav.byProject')}
          action={
            <button
              type="button"
              onClick={() => setCreatingProject(true)}
              aria-label={t('tracker.project.create')}
              title={t('tracker.project.create')}
              className="flex size-8 items-center justify-center rounded-md text-stone-500 hover:bg-stone-200/60 hover:text-stone-900 md:size-6"
            >
              <Plus aria-hidden className="size-4" />
            </button>
          }
        >
          <ul className="space-y-px">
            {activeProjects.map((project) => {
              const scoped = onList && scope === project.id
              const current = pathname === paths.project(project.id) || pathname.startsWith(`${paths.project(project.id)}/`)
              const count = t('tracker.project.openCount', { count: project.openIssueCount })
              return (
                <li key={project.id}>
                  <HrefLink
                    href={onList && !scoped ? listHref(listPath, { project: project.id, filter: teamFilter }) : paths.project(project.id)}
                    className={cn(NAV_LINK, current && NAV_ACTIVE.className, scoped && 'font-medium text-accent-strong')}
                    aria-current={current ? 'page' : undefined}
                    title={`${project.name} · ${count}`}
                    onClick={() => setMenuOpen(false)}
                  >
                    <span className="grid size-4 shrink-0 place-items-center"><ProjectSwatch color={project.color} /></span>
                    <span className="truncate">{project.name}</span>
                    {scoped ? (
                      <>
                        <Check aria-hidden className="text-accent" strokeWidth={2.5} />
                        <span className="sr-only">{t('tracker.nav.projectScope')}</span>
                      </>
                    ) : null}
                    <span className="sidebar-count">
                      <span className="sr-only">{count}</span>
                      <span aria-hidden>{project.openIssueCount.toLocaleString(language)}</span>
                    </span>
                  </HrefLink>
                </li>
              )
            })}
            {activeProjects.length === 0 ? (
              <li>
                <button type="button" onClick={() => setCreatingProject(true)} className={cn(NAV_LINK, 'w-full border border-dashed border-stone-300 text-stone-500')}>
                  <Plus aria-hidden />
                  {t('tracker.project.create')}
                </button>
                <p className="px-2 pt-1 text-[11px] leading-snug text-stone-400">{t('tracker.project.sidebarEmpty')}</p>
              </li>
            ) : null}
          </ul>
        </SidebarGroup>
        <SidebarGroup title={t('tracker.nav.views')}>
          <ul className="space-y-px">
            {views.map((view) => (
              <li key={view.id}>
                <HrefLink href={paths.view(view.id)} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
                  <Bookmark aria-hidden />
                  <span className="truncate">{view.name}</span>
                  {view.shared ? <span className="ml-auto text-[10px] text-stone-400">{t('tracker.view.shared')}</span> : null}
                </HrefLink>
              </li>
            ))}
            {views.length === 0 ? <li className="px-2 text-xs text-stone-400">{t('tracker.nav.noViews')}</li> : null}
          </ul>
        </SidebarGroup>
        <SidebarGroup title={t('tracker.nav.automation')}>
          <HrefLink href={paths.atWork} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <Bot aria-hidden />
            <span className="truncate">{t('tracker.nav.atWork')}</span>
          </HrefLink>
          <HrefLink href={paths.waiting} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <Hand aria-hidden />
            <span className="truncate">{t('tracker.nav.waiting')}</span>
          </HrefLink>
        </SidebarGroup>
      </nav>
      <div className="flex shrink-0 items-center gap-1 border-t border-line px-2 py-2">
        <button type="button" aria-haspopup="dialog" onClick={() => { closeMenu(); setOverlay('account') }} className="flex min-w-0 flex-1 items-center gap-2 rounded-lg p-1.5 text-left hover:bg-stone-200/60" title={me.name}>
          <Avatar person={me} size="md" />
          <span className="min-w-0 leading-tight">
            <span className="block truncate text-[13px] font-medium text-stone-900"><span className="sr-only">{t('tracker.nav.you')}: </span>{me.name}</span>
            <span className="block truncate text-[11px] text-stone-500">{workspace.key}{me.isAdmin ? ` · ${t('tracker.nav.admin')}` : ''}</span>
          </span>
        </button>
        <div className="flex items-center">
          <AppSwitcher language={language} />
          <button
            type="button"
            className={TOOL}
            aria-label={`${t('tracker.nav.language')}: ${t(language === 'ja' ? 'tracker.language.en' : 'tracker.language.ja')}`}
            title={t(language === 'ja' ? 'tracker.language.en' : 'tracker.language.ja')}
            onClick={() => setLanguage(language === 'ja' ? 'en' : 'ja')}
          >
            <Languages aria-hidden />
          </button>
          <HrefLink href={paths.settingsWorkspace} className={cn(TOOL, pathname.startsWith(`${paths.settings}/`) && 'bg-accent-soft text-accent-strong')} title={t('tracker.nav.settings')} aria-label={t('tracker.nav.settings')} onClick={() => setMenuOpen(false)}>
            <Settings aria-hidden />
          </HrefLink>
        </div>
      </div>
    </div>
  )

  return (
    <div className="flex h-dvh min-h-0 flex-col bg-canvas md:flex-row">
      <a
        href="#main"
        className="sr-only z-50 min-h-10 content-center rounded-md bg-white px-3 py-2 text-sm font-medium shadow focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('tracker.nav.skipToMain')}
      </a>
      {mobile ? (
        <Drawer.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line px-2">
            <Drawer.Trigger asChild>
              <button type="button" aria-label={t('tracker.nav.menu')} className={TOOL}><Menu aria-hidden /></button>
            </Drawer.Trigger>
            <span className="truncate text-sm font-semibold text-stone-900">{workspace.name === workspace.id ? workspace.key : workspace.name}</span>
            <button type="button" className={cn(TOOL, 'ml-auto')} aria-label={t('tracker.palette.title')} onClick={() => setUi({ palette: true, paletteStart: 'root' })}><Search aria-hidden /></button>
          </header>
          <Drawer.Portal>
            <Drawer.Overlay className="fixed inset-0 z-40 bg-stone-900/35" />
            <Drawer.Content id="tracker-sidebar" aria-describedby={undefined} className="fixed inset-y-0 left-0 z-40 w-[min(86vw,20rem)] bg-canvas shadow-xl animate-slide-in-left">
              <Drawer.Title className="sr-only">{t('tracker.nav.label')}</Drawer.Title>
              {sidebar}
            </Drawer.Content>
          </Drawer.Portal>
        </Drawer.Root>
      ) : (
        <aside id="tracker-sidebar" aria-label={t('tracker.nav.label')} className="h-full w-60 shrink-0">{sidebar}</aside>
      )}
      <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-hidden bg-white focus:outline-none md:my-2 md:mr-2 md:rounded-xl md:border md:border-line md:shadow-xs">
        {children}
      </main>
      <NewIssueDialog />
      <CreateProjectDialog open={creatingProject} onOpenChange={setCreatingProject} onCreated={(project) => {
        setMenuOpen(false)
        void navigate({ to: paths.project(project.id) } as never)
      }} />
      {overlay === 'account' ? (
        <Dialog open title={t('tracker.nav.account')} onOpenChange={() => setOverlay(null)}>
          <div className="mb-4 flex items-center gap-3">
            <Avatar person={me} />
            <div className="min-w-0 break-words">
              <p className="font-semibold">{me.name}</p>
              <p className="text-xs text-stone-500">{workspace.name} · {me.role}</p>
            </div>
          </div>
          <button type="button" className="sidebar-link w-full" onClick={shortcuts}>{t('tracker.nav.shortcuts')}</button>
        </Dialog>
      ) : null}
      {overlay === 'shortcuts' ? <Shortcuts close={() => setOverlay(null)} /> : null}
      {overlay === 'recent' ? <RecentIssues close={() => setOverlay(null)} /> : null}
      <CommandPalette navigation={navigation} />
      <Toaster />
    </div>
  )
}
