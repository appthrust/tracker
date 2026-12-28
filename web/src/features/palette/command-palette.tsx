// ⌘/Ctrl+K command palette: navigate (inbox, lists, epics, sprints, the current
// sprint, the agent views, "Reported by me", projects, views, report, settings, issues by
// identifier or title) and, when issues are focused or X-selected, change
// their status, priority, assignee (people or agents), labels, project (typing a new name
// offers to create that project and move them into it), estimate or sprint,
// or put them in an epic or story (issues the hierarchy or the sprint rules
// forbid are skipped and counted in the summary toast). E opens it straight
// at the estimate. ↑/↓ move, Enter runs, Backspace on an empty query goes
// back, Escape closes.
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { ArrowRight, BookMarked, Bookmark, Bot, Bug, ChartGantt, ChevronLeft, Circle, CircleDashed, Columns3, Diamond, FileText, FolderKanban, Hand, House, Inbox, Languages, List, Plus, Ruler, Search, Settings, SignalHigh, SquareKanban, Tag, UserRound, UserRoundPen, Users, Zap } from 'lucide-react'
import { Dialog as RDialog } from 'radix-ui'
import { useEffect, useId, useState, type ReactNode } from 'react'
import { milestonesQuery } from '../../api/project-delivery'
import { epicsQuery, issueSearchQuery, storiesQuery, useProjectMutations, useUpdateIssues } from '../../api/queries'
import type { Actor, IssueSummary, Person, UpdateIssueInput } from '../../api/tracker'
import { setLanguage, useText } from '../../i18n'
import { PRIORITIES } from '../../model/issues'
import { SIZES, sprintChoiceProblem } from '../../model/sprints'
import { listHref, paths } from '../../routes/paths'
import type { TeamNavigation } from '../../routes/team-navigation'
import { TeamMark } from '../teams/team-mark'
import { cn, errorDetail, errorMessageId, Kbd, showToast, splitHref } from '../../ui'
import { useBundling } from '../issues/hierarchy'
import { assigneeEdit, assigneeValue, useSprintOptions, usePeopleOptions } from '../issues/properties'
import { nextProjectColor, ProjectSwatch } from '../issues/projects'
import { useReference } from '../issues/use-reference'
import { ColorDot, PriorityIcon, StatusIcon, TypeIcon } from '../issues/visuals'
import { SprintIcon } from '../sprints/sprint-ui'
import { commandTargets, setUi, sharedProjectId, uiStore, useUi } from '../ui-state'

type Page = 'root' | 'status' | 'priority' | 'assignee' | 'labels' | 'project' | 'team' | 'openTeam' | 'epic' | 'story' | 'estimate' | 'sprint' | 'milestone'
type Command = { id: string; group: string; label: string; icon?: ReactNode; hint?: string; checked?: boolean; detail?: string; run: () => 'close' | 'stay' }

export function CommandPalette({ navigation }: { navigation: TeamNavigation }) {
  const open = useUi((state) => state.palette)
  return open ? <Palette navigation={navigation} /> : null
}

function Palette({ navigation }: { navigation: TeamNavigation }) {
  const { t, language } = useText()
  const navigate = useNavigate()
  const { statuses, labels, views, projects, activeProjects, activeTeams, me } = useReference()
  const createProject = useProjectMutations().create
  const context = useUi((state) => state.context)
  // Snapshot the targets at open: commands keep applying to them while the list re-renders.
  const [targetIds] = useState(() => commandTargets(uiStore.state).map((issue) => issue.id))
  const current = targetIds.map((id) => context.find((issue) => issue.id === id)).filter((issue): issue is IssueSummary => issue !== undefined)
  const [page, setPage] = useState<Page>(() => uiStore.state.paletteStart)
  const title = t(page === 'openTeam' ? 'tracker.teams.search' : 'tracker.palette.title')
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const updates = useUpdateIssues()
  const people = usePeopleOptions(page === 'assignee' ? query : '', page === 'assignee', current.map((issue) => issue.assignee))
  const search = useQuery({ ...issueSearchQuery(query), enabled: page === 'root' && query.trim().length > 0 })
  const epics = useQuery({ ...epicsQuery, enabled: page === 'epic' })
  const stories = useQuery({ ...storiesQuery, enabled: page === 'story' })
  const sprintChoices = useSprintOptions(current, page === 'sprint')
  const projectId = sharedProjectId(current)
  const milestones = useQuery(milestonesQuery(page === 'milestone' ? projectId : null))
  const bundle = useBundling()

  const close = () => setUi({ palette: false, paletteStart: 'root' })
  const go = (href: string) => () => {
    const { to, search: params } = splitHref(href)
    void navigate({ to, search: params } as never)
    return 'close' as const
  }
  const apply = (input: Parameters<typeof updates.run>[1], assignee?: Actor | null, delegator?: Person | null) => {
    void updates.run(current.map((issue) => issue.id), input, assignee, undefined, delegator).then((results) => {
      const failure = results.find((result) => result.status === 'rejected')
      if (failure && failure.status === 'rejected') {
        const known = errorMessageId(failure.reason)
        showToast({ tone: 'error', title: t('tracker.issue.saveFailed'), detail: [known ? t(known) : undefined, errorDetail(failure.reason)].filter(Boolean).join(' ') || undefined })
      }
    })
  }
  /** Applies `input` to the targets `allowed` accepts; the rest are skipped and counted in one toast. */
  const applySome = (input: UpdateIssueInput, allowed: (issue: IssueSummary) => boolean, done: (count: number) => string) => {
    const movable = current.filter(allowed)
    const skipped = current.length - movable.length
    const skippedText = skipped > 0 ? t('tracker.sprint.skipped', { count: skipped }) : undefined
    if (movable.length === 0) {
      showToast({ tone: 'error', title: t('tracker.bundle.nothing'), detail: skippedText })
      return
    }
    void updates.run(movable.map((issue) => issue.id), input).then((results) => {
      const failure = results.find((result) => result.status === 'rejected')
      if (failure && failure.status === 'rejected') {
        const known = errorMessageId(failure.reason)
        showToast({ tone: 'error', title: t('tracker.issue.saveFailed'), detail: [known ? t(known) : undefined, errorDetail(failure.reason), skippedText].filter(Boolean).join(' ') || undefined })
      }
      const succeeded = results.length - results.filter((result) => result.status === 'rejected').length
      if (succeeded > 0) showToast({ tone: 'success', title: done(succeeded), detail: skippedText })
    })
  }
  const subject = current.length === 1 ? current[0]!.identifier : t('tracker.list.count', { count: current.length })

  const commands: Command[] = (() => {
    const groupActions = t('tracker.palette.groupActions', { subject })
    if (page === 'status')
      return statuses.map((status, index) => ({
        id: `status-${status.id}`,
        group: groupActions,
        label: status.name,
        icon: <StatusIcon status={status} />,
        hint: String(index + 1),
        checked: current.length > 0 && current.every((issue) => issue.statusId === status.id),
        run: () => (apply({ statusId: status.id }), 'close'),
      }))
    if (page === 'priority')
      return PRIORITIES.map((priority) => ({
        id: `priority-${priority}`,
        group: groupActions,
        label: t(`tracker.priority.${priority}`),
        icon: <PriorityIcon priority={priority} />,
        checked: current.length > 0 && current.every((issue) => issue.priority === priority),
        run: () => (apply({ priority }), 'close'),
      }))
    if (page === 'assignee')
      return people.options.map((option) => {
        const sub = assigneeValue(option.value)
        return {
          id: `assignee-${option.value}`,
          group: groupActions,
          label: option.label,
          icon: option.icon,
          hint: option.hint,
          detail: option.disabled ? option.detail : undefined,
          checked: current.length > 0 && current.every((issue) => (issue.assignee?.sub ?? null) === sub),
          run: () => {
            if (option.disabled) {
              showToast({ tone: 'error', title: t('tracker.disclosure.oneByOneTitle', { agent: option.label }), detail: t('tracker.disclosure.oneByOneBody') })
              return 'stay' as const
            }
            // Every target gets the same assignee (and, for an agent, the signed-in person as delegator).
            const { input, assignee, delegator } = assigneeEdit(current[0]?.id ?? '', sub, people.people, me)
            apply(input, assignee, delegator)
            return 'close' as const
          },
        }
      })
    if (page === 'labels')
      return labels.map((label) => {
        const all = current.length > 0 && current.every((issue) => issue.labelIds.includes(label.id))
        return {
          id: `label-${label.id}`,
          group: groupActions,
          label: label.name,
          icon: <ColorDot color={label.color} />,
          checked: all,
          run: () => {
            for (const issue of current) {
              const labelIds = all ? issue.labelIds.filter((id) => id !== label.id) : issue.labelIds.includes(label.id) ? issue.labelIds : [...issue.labelIds, label.id]
              updates.mutate({ id: issue.id, input: { labelIds } })
            }
            return 'stay'
          },
        }
      })
    if (page === 'epic' || page === 'story') {
      const groupBy = page
      const groups = (page === 'epic' ? epics.data?.items : stories.data?.items) ?? []
      return [
        {
          id: `${page}-none`,
          group: groupActions,
          label: page === 'epic' ? t('tracker.palette.removeEpic') : t('tracker.palette.removeStory'),
          icon: <CircleDashed />,
          run: () => (bundle(current, groupBy, null), 'close' as const),
        },
        ...groups.map((group) => ({
          id: `${page}-${group.id}`,
          group: groupActions,
          label: `${group.identifier} ${group.title}`,
          icon: <TypeIcon type={group.type} />,
          checked: current.length > 0 && current.every((issue) => issue[groupBy]?.id === group.id),
          run: () => (bundle(current, groupBy, group), 'close' as const),
        })),
      ]
    }
    if (page === 'estimate')
      return [null, ...SIZES].map((size) => ({
        id: `estimate-${size ?? 'none'}`,
        group: groupActions,
        label: size ?? t('tracker.estimate.none'),
        icon: size ? <Ruler /> : <CircleDashed />,
        checked: current.length > 0 && current.every((issue) => issue.estimate === size),
        run: () => (applySome({ estimate: size }, (issue) => issue.type !== 'epic', (count) => (size ? t('tracker.estimate.set', { count, size }) : t('tracker.estimate.cleared', { count }))), 'close' as const),
      }))
    if (page === 'sprint')
      return sprintChoices.options.map((option) => {
        const sprint = sprintChoices.sprints.find((candidate) => candidate.id === option.value) ?? null
        return {
          id: `sprint-${option.value}`,
          group: groupActions,
          label: option.label,
          icon: sprint ? <SprintIcon state={sprint.state} /> : <CircleDashed />,
          detail: option.disabled ? option.detail : undefined,
          checked: current.length > 0 && current.every((issue) => (issue.sprint?.id ?? null) === (sprint?.id ?? null)),
          run: () => (
            applySome(
              { sprintId: sprint?.id ?? null },
              (issue) => (issue.sprint?.id ?? null) !== (sprint?.id ?? null) && !sprintChoiceProblem(issue, sprint),
              (count) => (sprint ? t('tracker.sprint.moved', { count, name: sprint.name }) : t('tracker.sprint.movedBacklog', { count }))
            ),
            'close' as const
          ),
        }
      })
    if (page === 'milestone') {
      if (!projectId || current.length !== targetIds.length) return []
      if (milestones.isError) {
        return [{ id: 'milestone-retry', group: groupActions, label: t('tracker.nav.milestoneError'), run: () => { void milestones.refetch(); return 'stay' } }]
      }
      if (!milestones.data) return []
      const choices = activeProjects.some((project) => project.id === projectId) ? milestones.data : []
      return [...choices, null].map<Command>((stage) => {
        const milestoneId = stage?.id ?? null
        return {
          id: `milestone-${milestoneId ?? 'none'}`,
          group: t('tracker.milestone.label'),
          label: stage?.name ?? t('tracker.milestone.none'),
          detail: stage?.targetDate ?? undefined,
          icon: stage ? <Diamond /> : <CircleDashed />,
          checked: current.every((issue) => issue.milestoneId === milestoneId),
          run: () => (apply({ milestoneId }), 'close'),
        }
      })
    }
    // Opening a team never changes the responsible team on selected issues.
    if (page === 'openTeam') {
      const destination = t(({ issues: 'tracker.product', sprint: 'tracker.nav.currentSprint', projects: 'tracker.project.sidebar', home: 'tracker.nav.home' } as const)[navigation.area])
      return activeTeams.map((team) => ({
        id: `open-team-${team.id}`, group: title, label: team.name, icon: <TeamMark team={team} />,
        detail: destination, checked: team.id === navigation.teamId, run: go(navigation.href(team.id)),
      }))
    }
    if (page === 'team') {
      return [null, ...activeTeams].map((team) => {
        const teamId = team?.id ?? null
        return {
          id: `team-${teamId ?? 'none'}`,
          group: groupActions,
          label: team?.name ?? t('tracker.team.none'),
          icon: team ? <Users /> : <CircleDashed />,
          checked: current.length > 0 && current.every((issue) => issue.teamId === teamId),
          run: () => (apply({ teamId }), 'close' as const),
        }
      })
    }
    if (page === 'project') {
      const typed = query.trim()
      const moveTo = (projectId: string | null) => apply({ projectId })
      return [
        {
          id: 'project-none',
          group: groupActions,
          label: t('tracker.project.none'),
          icon: <CircleDashed />,
          checked: current.length > 0 && current.every((issue) => issue.projectId === null),
          run: () => (moveTo(null), 'close'),
        },
        ...activeProjects.map((project) => ({
          id: `project-${project.id}`,
          group: groupActions,
          label: project.name,
          icon: <ProjectSwatch color={project.color} />,
          checked: current.length > 0 && current.every((issue) => issue.projectId === project.id),
          run: () => (moveTo(project.id), 'close' as const),
        })),
        ...(typed && !projects.some((project) => project.name === typed)
          ? [
              {
                id: 'project-create',
                group: groupActions,
                label: t('tracker.project.createNamed', { name: typed }),
                icon: <Plus />,
                run: () => {
                  // The palette closes (unmounts) at once, which drops per-call `mutate` callbacks; the promise still settles.
                  void createProject.mutateAsync({ name: typed, color: nextProjectColor(projects) }).then(
                    (project) => {
                      showToast({ tone: 'success', title: t('tracker.project.created', { name: project.name }) })
                      moveTo(project.id)
                    },
                    (error: unknown) => {
                      const known = errorMessageId(error)
                      showToast({ tone: 'error', title: t('tracker.project.createFailed'), detail: [known ? t(known) : undefined, errorDetail(error)].filter(Boolean).join(' ') || undefined })
                    }
                  )
                  return 'close' as const
                },
              },
            ]
          : []),
      ]
    }

    const list: Command[] = []
    if (current.length > 0) {
      const sub = (next: Page) => () => {
        setPage(next)
        setQuery('')
        setActive(0)
        return 'stay' as const
      }
      list.push(
        { id: 'act-status', group: groupActions, label: t('tracker.property.changeStatus'), icon: <Circle />, run: sub('status') },
        { id: 'act-priority', group: groupActions, label: t('tracker.property.changePriority'), icon: <SignalHigh />, run: sub('priority') },
        { id: 'act-assignee', group: groupActions, label: t('tracker.property.changeAssignee'), icon: <UserRound />, run: sub('assignee') },
        { id: 'act-labels', group: groupActions, label: t('tracker.property.changeLabels'), icon: <Tag />, run: sub('labels') },
        { id: 'act-project', group: groupActions, label: t('tracker.project.change'), icon: <FolderKanban />, run: sub('project') },
        { id: 'act-team', group: groupActions, label: t('tracker.nav.changeTeam'), icon: <Users />, run: sub('team') },
        { id: 'act-epic', group: groupActions, label: t('tracker.palette.setEpic'), icon: <Zap />, run: sub('epic') },
        { id: 'act-story', group: groupActions, label: t('tracker.palette.setStory'), icon: <BookMarked />, run: sub('story') },
        { id: 'act-estimate', group: groupActions, label: t('tracker.estimate.change'), icon: <Ruler />, hint: 'E', run: sub('estimate') },
        { id: 'act-sprint', group: groupActions, label: t('tracker.sprint.move'), icon: <SprintIcon />, run: sub('sprint') }
      )
      if (projectId && current.length === targetIds.length) list.push({ id: 'act-milestone', group: groupActions, label: t('tracker.nav.changeMilestone'), icon: <Diamond />, hint: '⇧M', run: sub('milestone') })
      if (current.length === 1) list.push({ id: 'act-open', group: groupActions, label: t('tracker.palette.openIssue', { identifier: current[0]!.identifier }), icon: <ArrowRight />, run: go(paths.issue(current[0]!.identifier)) })
    }
    const nav = t('tracker.palette.groupNavigate')
    const scope = projectId ?? uiStore.state.scope
    if (scope && projects.some((project) => project.id === scope)) {
      list.push({ id: 'nav-documents', group: nav, label: t('tracker.nav.documents'), icon: <FileText />, run: go(paths.documents(scope)) })
    }
    list.push(
      { id: 'nav-new', group: nav, label: t('tracker.nav.newIssue'), icon: <Plus />, hint: 'C', run: () => (setUi({ newIssue: {} }), 'close') },
      { id: 'nav-home', group: nav, label: t('tracker.nav.home'), icon: <House />, run: go(paths.home) },
      { id: 'nav-teams', group: nav, label: t('tracker.team.plural'), icon: <Users />, run: go(paths.teams) },
      { id: 'open-team', group: nav, label: t('tracker.teams.search'), icon: <Search />, hint: 'O T', run: () => { setPage('openTeam'); setQuery(''); setActive(0); return 'stay' } },
      { id: 'nav-projects', group: nav, label: t('tracker.project.sidebar'), icon: <FolderKanban />, run: go(paths.projects) },
      { id: 'nav-timeline', group: nav, label: t('tracker.nav.projectTimeline'), icon: <ChartGantt />, run: go(paths.timeline) },
      ...activeTeams.map((team) => ({ id: `nav-team-${team.id}`, group: nav, label: team.name, icon: <TeamMark team={team} />, run: go(navigation.href(team.id)) })),
      { id: 'nav-inbox', group: nav, label: t('tracker.palette.goInbox'), icon: <Inbox />, hint: 'G I', run: go(paths.inbox) },
      { id: 'nav-report', group: nav, label: t('tracker.nav.report'), icon: <Bug />, hint: '⇧R', run: go(paths.report) },
      { id: 'nav-issues', group: nav, label: t('tracker.nav.issues'), icon: <List />, run: go(paths.issues) },
      { id: 'nav-board', group: nav, label: t('tracker.nav.board'), icon: <Columns3 />, run: go(paths.board) },
      { id: 'nav-epics', group: nav, label: t('tracker.palette.goEpics'), icon: <Zap />, run: go(paths.epics) },
      { id: 'nav-sprints', group: nav, label: t('tracker.palette.goSprints'), icon: <SprintIcon />, hint: 'G S', run: go(paths.sprints) },
      { id: 'nav-current-sprint', group: nav, label: t('tracker.palette.goCurrentSprint'), icon: <SquareKanban />, run: go(paths.currentSprint) },
      { id: 'nav-at-work', group: nav, label: t('tracker.nav.atWork'), icon: <Bot />, run: go(paths.atWork) },
      { id: 'nav-waiting', group: nav, label: t('tracker.nav.waiting'), icon: <Hand />, run: go(paths.waiting) },
      { id: 'nav-reported', group: nav, label: t('tracker.palette.goReported'), icon: <UserRoundPen />, run: go(paths.reported) },
      ...activeProjects.map((project) => ({
        id: `nav-project-${project.id}`,
        group: nav,
        label: t('tracker.palette.goProject', { name: project.name }),
        icon: <ProjectSwatch color={project.color} />,
        run: go(listHref(paths.issues, { project: project.id })),
      })),
      ...views.map((view) => ({ id: `nav-view-${view.id}`, group: nav, label: t('tracker.palette.goView', { name: view.name }), icon: <Bookmark />, run: go(paths.view(view.id)) })),
      { id: 'nav-settings-workspace', group: nav, label: t('tracker.settings.workspace'), icon: <Settings />, run: go(paths.settingsWorkspace) },
      { id: 'nav-settings-statuses', group: nav, label: t('tracker.settings.statuses'), icon: <Settings />, run: go(paths.settingsStatuses) },
      { id: 'nav-settings-labels', group: nav, label: t('tracker.property.labels'), icon: <Settings />, run: go(paths.settingsLabels) },
      { id: 'nav-settings-projects', group: nav, label: t('tracker.project.sidebar'), icon: <Settings />, run: go(paths.settingsProjects) },
      { id: 'nav-settings-agents', group: nav, label: t('tracker.settings.agents'), icon: <Settings />, run: go(paths.settingsAgents) },
      {
        id: 'nav-language',
        group: nav,
        label: t('tracker.palette.language', { language: t(language === 'ja' ? 'tracker.language.en' : 'tracker.language.ja') }),
        icon: <Languages />,
        run: () => (setLanguage(language === 'ja' ? 'en' : 'ja'), 'close'),
      }
    )
    return list
  })()

  const needle = query.trim().toLowerCase()
  const visible: Command[] = (() => {
    const filtered = page === 'assignee' || !needle ? commands : commands.filter((command) => command.label.toLowerCase().includes(needle))
    if (page !== 'root' || !needle) return filtered
    const issues = (search.data?.items ?? []).slice(0, 8).map<Command>((issue) => ({
      id: `issue-${issue.id}`,
      group: t('tracker.palette.groupIssues'),
      label: `${issue.identifier} ${issue.title}`,
      icon: <StatusIcon status={statuses.find((status) => status.id === issue.statusId)} />,
      run: go(paths.issue(issue.identifier)),
    }))
    return [...filtered, ...issues]
  })()
  const activeIndex = Math.min(active, Math.max(visible.length - 1, 0))
  useEffect(() => setActive(0), [needle, page])
  useEffect(() => {
    document.getElementById(`${listId}-${activeIndex}`)?.scrollIntoView({ block: 'nearest' })
  }, [listId, activeIndex, page])

  const runCommand = (command: Command | undefined) => {
    if (!command) return
    if (command.run() === 'close') close()
  }

  return (
    <RDialog.Root open onOpenChange={(next) => !next && close()}>
      <RDialog.Portal>
        <RDialog.Overlay className="fixed inset-0 z-50 bg-stone-900/30 animate-fade-in" />
        <RDialog.Content
          aria-describedby={undefined}
          className="fixed top-[12vh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border border-line bg-white shadow-2xl animate-pop-in focus:outline-none"
        >
          <RDialog.Title className="sr-only">{title}</RDialog.Title>
          {current.length > 0 && page !== 'openTeam' ? (
            <div className="flex items-center gap-2 border-b border-stone-100 px-4 pt-3 pb-2 text-xs text-stone-500">
              {page !== 'root' ? (
                <button type="button" aria-label={t('tracker.palette.back')} onClick={() => setPage('root')} className="-ml-1 rounded p-0.5 hover:bg-stone-100 hover:text-stone-900">
                  <ChevronLeft aria-hidden className="size-3.5" />
                </button>
              ) : null}
              <span className="truncate rounded bg-stone-100 px-1.5 py-0.5 font-medium text-stone-700">
                {current.length === 1 ? `${current[0]!.identifier} ${current[0]!.title}` : subject}
              </span>
            </div>
          ) : null}
          <input
            autoFocus
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-autocomplete="list"
            aria-label={title}
            aria-activedescendant={visible[activeIndex] ? `${listId}-${activeIndex}` : undefined}
            value={query}
            placeholder={page === 'openTeam' ? title : page === 'root' ? t('tracker.palette.placeholder') : t('tracker.palette.placeholderPick')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const step = event.key === 'ArrowDown' ? 1 : -1
                setActive((activeIndex + step + visible.length) % Math.max(visible.length, 1))
              } else if (event.key === 'Enter') {
                event.preventDefault()
                runCommand(visible[activeIndex])
              } else if (event.key === 'Backspace' && !query && page !== 'root') {
                event.preventDefault()
                setPage('root')
              } else if (/^[0-9]$/.test(event.key) && !query && page !== 'root') {
                const command = visible.find((candidate) => candidate.hint === event.key)
                if (command) {
                  event.preventDefault()
                  runCommand(command)
                }
              }
            }}
            className="block h-12 w-full border-b border-line px-4 text-[15px] text-stone-900 placeholder:text-stone-400 focus:outline-none"
          />
          <ul id={listId} role="listbox" aria-label={title} className="max-h-[50vh] overflow-y-auto p-1.5">
            {visible.length === 0 ? <li className="px-3 py-6 text-center text-sm text-stone-500">{search.isFetching || milestones.isFetching ? t('tracker.common.loading') : t('tracker.palette.empty')}</li> : null}
            {visible.map((command, index) => (
              <li key={command.id} role="presentation">
                {page !== 'openTeam' && (index === 0 || visible[index - 1]!.group !== command.group) ? (
                  <p role="presentation" className="px-2.5 pt-2 pb-1 text-[11px] font-medium text-stone-400">
                    {command.group}
                  </p>
                ) : null}
                <div
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  aria-checked={command.checked}
                  onPointerMove={() => setActive(index)}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => runCommand(command)}
                  className={cn(
                    'flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-[13px] text-stone-700 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-stone-500',
                    index === activeIndex && 'bg-stone-100 text-stone-900'
                  )}
                >
                  {command.icon ? <span className="flex shrink-0 items-center">{command.icon}</span> : null}
                  <span className="min-w-0 flex-1 truncate">{command.label}</span>
                  {command.detail ? <span className="shrink-0 truncate text-[11px] text-stone-400">{command.detail}</span> : null}
                  {command.checked ? <span className="text-xs text-accent">✓</span> : null}
                  {command.hint ? <Kbd>{command.hint}</Kbd> : null}
                </div>
              </li>
            ))}
          </ul>
          {page === 'openTeam' ? (
            <div className="flex items-center gap-2 border-t border-line bg-canvas px-4 py-2.5 text-xs text-stone-500">
              <Kbd>↑ ↓</Kbd>{t('tracker.teams.search')}
              <Kbd className="ml-auto">Esc</Kbd>{t('tracker.common.close')}
            </div>
          ) : null}
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  )
}
