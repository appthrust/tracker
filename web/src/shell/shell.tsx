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
import { Bookmark, Bot, Bug, ChartGantt, Columns3, Command, FolderKanban, Hand, House, Inbox, Languages, List, Menu, Plus, Search, Settings, SquareKanban, UserRoundPen, Users, X, Zap } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { issueGroupsQuery } from '../api/issue-groups'
import { inboxQuery, sprintsQuery } from '../api/queries'
import type { Filter } from '../api/tracker'
import { FILTER_INPUT_ID } from '../features/issues/filter-bar'
import { NewIssueDialog } from '../features/issues/new-issue-dialog'
import { CreateProjectDialog, ProjectSwatch } from '../features/issues/projects'
import { CommandPalette } from '../features/palette/command-palette'
import { SprintIcon } from '../features/sprints/sprint-ui'
import { commandTargets, insideOverlay, isPlainShortcut, isTypingTarget, MOD_KEY, setUi, sharedProjectId, uiStore, useUi } from '../features/ui-state'
import { setLanguage, useText } from '../i18n'
import { listHref, paths } from '../routes/paths'
import { Avatar, cn, HrefLink, Kbd, Toaster } from '../ui'
import { useSession } from './use-session'

const NAV_LINK = 'flex h-8 items-center gap-2 rounded-md px-2 text-[13px] text-stone-600 hover:bg-stone-200/50 hover:text-stone-900 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-stone-400'
const NAV_ACTIVE = { className: 'bg-stone-200/70 font-medium text-stone-900 [&_svg]:text-stone-600' }
/** The open issues the caller reported; the sidebar only counts them. */
const REPORTED_OPEN: Filter = { reporter: ['me'], category: ['backlog', 'unstarted', 'started'] }
/** G then S must follow within this window. */
const SEQUENCE_MS = 1200

function useGlobalKeys() {
  const navigate = useNavigate()
  const client = useQueryClient()
  useEffect(() => {
    let pendingG = 0
    const onKeyDown = (event: KeyboardEvent) => {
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
      if (key === 'i' && Date.now() - pendingG < SEQUENCE_MS) {
        event.preventDefault()
        pendingG = 0
        void navigate({ to: paths.inbox } as never)
        return
      }
      if (key === 's' && Date.now() - pendingG < SEQUENCE_MS) {
        event.preventDefault()
        pendingG = 0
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
      pendingG = key === 'g' ? Date.now() : 0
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
  const [creatingProject, setCreatingProject] = useState(false)
  const navigate = useNavigate()
  const scope = useUi((state) => state.scope)
  const reportedOpenCount = useQuery(issueGroupsQuery(REPORTED_OPEN, 'status')).data?.reduce((sum, group) => sum + group.count, 0)
  const activeSprint = useQuery(sprintsQuery).data?.find((sprint) => sprint.state === 'active')
  const inboxCount = useQuery(inboxQuery).data?.length
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  // A project in the sidebar scopes the board, the epics overview or "Reported by me" while it is open, else the list.
  const listPath = pathname === paths.board || pathname === paths.reported || pathname === paths.epics ? pathname : paths.issues
  const onList = pathname === listPath
  useGlobalKeys()

  const sidebar = (
    <div className="flex h-full flex-col gap-4 px-2.5 py-3">
      <div className="flex items-center gap-2 px-1.5">
        <span aria-hidden className="grid size-6 place-items-center rounded-md bg-accent text-[11px] font-bold text-white">
          {workspace.key.slice(0, 2)}
        </span>
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-stone-900" title={workspace.name}>
          {t('tracker.product')}
        </span>
        <AppSwitcher language={language} />
      </div>
      <div className="flex gap-1.5 px-0.5">
        <button
          type="button"
          onClick={() => setUi({ newIssue: {} })}
          className="flex h-8 flex-1 items-center gap-2 rounded-md border border-line bg-white px-2 text-[13px] text-stone-700 shadow-xs hover:bg-stone-50"
        >
          <Plus aria-hidden className="size-4 text-stone-500" />
          {t('tracker.nav.newIssue')}
          <Kbd className="ml-auto">C</Kbd>
        </button>
        <button
          type="button"
          onClick={() => setUi({ palette: true, paletteStart: 'root' })}
          aria-label={t('tracker.palette.title')}
          title={`${t('tracker.palette.title')} (${MOD_KEY}K)`}
          className="flex size-8 items-center justify-center rounded-md border border-line bg-white text-stone-500 shadow-xs hover:bg-stone-50"
        >
          <Search aria-hidden className="size-4" />
        </button>
      </div>
      <nav aria-label={t('tracker.nav.label')} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        <div className="space-y-0.5">
          <HrefLink href={paths.home} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <House aria-hidden />
            {t('tracker.nav.home')}
          </HrefLink>
          <HrefLink href={paths.inbox} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <Inbox aria-hidden />
            <span className="truncate">{t('tracker.nav.inbox')}</span>
            {inboxCount ? (
              <span className="ml-auto min-w-5 rounded-full bg-accent px-1.5 text-center text-[11px] leading-5 font-medium text-white tabular-nums" title={t('tracker.inbox.count', { count: inboxCount })}>
                <span className="sr-only">{t('tracker.inbox.count', { count: inboxCount })}</span>
                <span aria-hidden>{inboxCount}</span>
              </span>
            ) : (
              <Kbd className="ml-auto">G I</Kbd>
            )}
          </HrefLink>
          <HrefLink href={paths.teams} className={NAV_LINK} activeProps={NAV_ACTIVE} onClick={() => setMenuOpen(false)}>
            <Users aria-hidden />
            {t('tracker.team.plural')}
          </HrefLink>
          <HrefLink href={paths.projects} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ exact: true, includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <FolderKanban aria-hidden />
            {t('tracker.project.sidebar')}
          </HrefLink>
          <HrefLink href={paths.timeline} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <ChartGantt aria-hidden />
            {t('tracker.nav.projectTimeline')}
          </HrefLink>
          <HrefLink href={listHref(paths.issues, { project: scope })} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <List aria-hidden />
            {t('tracker.nav.issues')}
          </HrefLink>
          <HrefLink href={listHref(paths.board, { project: scope })} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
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
            <Kbd className="ml-auto">G S</Kbd>
          </HrefLink>
          <HrefLink href={paths.currentSprint} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <SquareKanban aria-hidden />
            <span className="truncate">{t('tracker.nav.currentSprint')}</span>
            {activeSprint ? <span className="ml-auto max-w-20 truncate text-[11px] text-stone-400">{activeSprint.name}</span> : null}
          </HrefLink>
        </div>
        <div className="space-y-0.5">
          <HrefLink href={paths.atWork} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <Bot aria-hidden />
            <span className="truncate">{t('tracker.nav.atWork')}</span>
          </HrefLink>
          <HrefLink href={paths.waiting} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <Hand aria-hidden />
            <span className="truncate">{t('tracker.nav.waiting')}</span>
          </HrefLink>
          <HrefLink href={paths.report} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <Bug aria-hidden />
            {t('tracker.nav.report')}
            <Kbd className="ml-auto">⇧R</Kbd>
          </HrefLink>
          <HrefLink href={listHref(paths.reported, { project: scope })} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ includeSearch: false }} onClick={() => setMenuOpen(false)}>
            <UserRoundPen aria-hidden />
            <span className="truncate">{t('tracker.nav.reported')}</span>
            {reportedOpenCount !== undefined ? (
              <span className="ml-auto text-[11px] text-stone-400 tabular-nums" title={t('tracker.project.openCount', { count: reportedOpenCount })}>
                <span className="sr-only">{t('tracker.project.openCount', { count: reportedOpenCount })}</span>
                <span aria-hidden>{reportedOpenCount}</span>
              </span>
            ) : null}
          </HrefLink>
        </div>
        {joined.length ? (
          <div>
            <p className="px-2 pb-1 text-[11px] font-medium text-stone-500">{t('tracker.nav.teamWork')}</p>
            {joined.map((team) => (
              <HrefLink key={team.id} href={paths.team(team.id)} className={NAV_LINK} activeProps={NAV_ACTIVE} onClick={() => setMenuOpen(false)}>
                <Users aria-hidden />
                <span className="truncate">{team.name}</span>
                <span className="ml-auto text-[11px] tabular-nums text-stone-500">{team.openIssueCount}</span>
              </HrefLink>
            ))}
          </div>
        ) : null}
        <div>
          <div className="flex items-center justify-between pr-1 pb-1 pl-2">
            <p className="text-[11px] font-medium text-stone-400">{t('tracker.project.sidebar')}</p>
            <button
              type="button"
              onClick={() => setCreatingProject(true)}
              aria-label={t('tracker.project.create')}
              title={t('tracker.project.create')}
              className="flex size-5 items-center justify-center rounded text-stone-400 hover:bg-stone-200/60 hover:text-stone-700"
            >
              <Plus aria-hidden className="size-3.5" />
            </button>
          </div>
          <ul className="space-y-0.5">
            {activeProjects.map((project) => (
              <li key={project.id}>
                <HrefLink
                  href={onList ? listHref(listPath, { project: project.id }) : paths.project(project.id)}
                  className={cn(NAV_LINK, (pathname === paths.project(project.id) || pathname.startsWith(`${paths.project(project.id)}/`) || (onList && scope === project.id)) && NAV_ACTIVE.className)}
                  aria-current={onList && scope === project.id ? 'page' : undefined}
                  activeOptions={{ includeSearch: true }}
                  title={t('tracker.project.openCount', { count: project.openIssueCount })}
                  onClick={() => setMenuOpen(false)}
                >
                  <ProjectSwatch color={project.color} className="ml-0.5 size-2.5" />
                  <span className="truncate">{project.name}</span>
                  <span className="ml-auto text-[11px] text-stone-400 tabular-nums">
                    <span className="sr-only">{t('tracker.project.openCount', { count: project.openIssueCount })}</span>
                    <span aria-hidden>{project.openIssueCount}</span>
                  </span>
                </HrefLink>
              </li>
            ))}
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
        </div>
        <div>
          <p className="px-2 pb-1 text-[11px] font-medium text-stone-400">{t('tracker.nav.views')}</p>
          <ul className="space-y-0.5">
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
        </div>
      </nav>
      <div className="space-y-0.5 border-t border-line pt-2">
        <HrefLink href={paths.settingsWorkspace} className={NAV_LINK} activeProps={NAV_ACTIVE} activeOptions={{ exact: false, includeSearch: false }} onClick={() => setMenuOpen(false)}>
          <Settings aria-hidden />
          {t('tracker.nav.settings')}
        </HrefLink>
        <button type="button" onClick={() => setUi({ palette: true, paletteStart: 'root' })} className={cn(NAV_LINK, 'w-full')}>
          <Command aria-hidden />
          {t('tracker.palette.title')}
          <Kbd className="ml-auto">{`${MOD_KEY}K`}</Kbd>
        </button>
        <button
          type="button"
          className={cn(NAV_LINK, 'w-full')}
          aria-label={`${t('tracker.nav.language')}: ${t(language === 'ja' ? 'tracker.language.en' : 'tracker.language.ja')}`}
          onClick={() => setLanguage(language === 'ja' ? 'en' : 'ja')}
        >
          <Languages aria-hidden />
          <span lang={language === 'ja' ? 'en' : 'ja'}>{t(language === 'ja' ? 'tracker.language.en' : 'tracker.language.ja')}</span>
        </button>
        <div className="flex h-9 items-center gap-2 px-2 text-[13px] text-stone-700">
          <Avatar person={me} size="xs" />
          <span className="min-w-0 flex-1 truncate">
            <span className="sr-only">{t('tracker.nav.you')}: </span>
            {me.name}
          </span>
          {me.isAdmin ? <span className="rounded bg-stone-200/70 px-1.5 text-[10px] text-stone-500">{t('tracker.nav.admin')}</span> : null}
        </div>
      </div>
    </div>
  )

  return (
    <div className="flex h-dvh min-h-0 flex-col md:flex-row">
      <a
        href="#main"
        className="sr-only z-50 min-h-10 content-center rounded-md bg-white px-3 py-2 text-sm font-medium shadow focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('tracker.nav.skipToMain')}
      </a>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-stone-50 px-3 md:hidden">
        <button
          type="button"
          aria-label={menuOpen ? t('tracker.common.close') : t('tracker.nav.menu')}
          aria-expanded={menuOpen}
          aria-controls="tracker-sidebar"
          onClick={() => setMenuOpen((open) => !open)}
          className="flex size-9 items-center justify-center rounded-md text-stone-600 hover:bg-stone-200/60"
        >
          {menuOpen ? <X aria-hidden className="size-5" /> : <Menu aria-hidden className="size-5" />}
        </button>
        <span className="text-sm font-semibold text-stone-900">{t('tracker.product')}</span>
      </header>
      <aside
        id="tracker-sidebar"
        aria-label={t('tracker.nav.label')}
        className={cn(
          'shrink-0 border-line bg-stone-50 md:block md:h-full md:w-56 md:border-r',
          menuOpen ? 'fixed inset-x-0 top-12 bottom-0 z-40 block overflow-y-auto border-t' : 'hidden'
        )}
      >
        {sidebar}
      </aside>
      <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 bg-white focus:outline-none">
        {children}
      </main>
      <NewIssueDialog />
      <CreateProjectDialog open={creatingProject} onOpenChange={setCreatingProject} onCreated={(project) => {
        setMenuOpen(false)
        void navigate({ to: paths.project(project.id) } as never)
      }} />
      <CommandPalette />
      <Toaster />
    </div>
  )
}
