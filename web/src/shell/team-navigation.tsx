import { useQuery } from '@tanstack/react-query'
import { Box, ChevronDown, ChevronRight, CircleDot, Keyboard, Layers, RefreshCcw, Search, Settings, SquarePen, Users } from 'lucide-react'
import { DropdownMenu } from 'radix-ui'
import { useEffect, useId, useState } from 'react'
import { issuePreviewQuery } from '../api/queries'
import type { Team, Workspace } from '../api/tracker'
import { TeamMark } from '../features/teams/team-mark'
import { MOD_KEY, setUi } from '../features/ui-state'
import { useText } from '../i18n'
import { paths } from '../routes/paths'
import type { TeamNavigation } from '../routes/team-navigation'
import { cn, Dialog, HrefLink, Kbd, Loading, LoadFailed } from '../ui'

export function TeamRow({ team, navigation, initiallyOpen, close }: {
  team: Team; navigation: TeamNavigation; initiallyOpen: boolean; close: () => void
}) {
  const { t, language } = useText()
  const id = useId()
  const selected = navigation.teamId === team.id
  const [open, setOpen] = useState(selected || initiallyOpen)
  useEffect(() => {
    if (selected) setOpen(true)
  }, [selected, navigation.area])
  const links = [
    ['issues', CircleDot, t('tracker.product')],
    ['sprint', RefreshCcw, t('tracker.nav.currentSprint')],
    ['projects', Box, t('tracker.project.sidebar')],
  ] as const
  return (
    <div role="group" aria-label={team.name}>
      <div className="flex items-center gap-0.5">
        <button type="button" aria-label={t('tracker.nav.teamMenu', { name: team.name })} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="grid size-9 shrink-0 place-items-center rounded-md text-stone-500 hover:bg-stone-200/60 md:size-6">
          <ChevronRight aria-hidden className={cn('size-3.5 transition-transform', open && 'rotate-90')} />
        </button>
        <HrefLink href={paths.team(team.id)} title={team.name} onClick={close} activeProps={{ className: 'sidebar-current' }} className={cn('sidebar-link min-w-0 flex-1 pl-1 font-semibold', selected && !open && 'text-accent-strong')}>
          <TeamMark team={team} /><span className="truncate">{team.name}</span>
        </HrefLink>
      </div>
      <div id={id} hidden={!open} className="mt-0.5 mb-1.5 ml-[17px] space-y-px border-l border-line pl-2.5 md:ml-3">
        {links.map(([area, Icon, label]) => {
          const current = selected && navigation.area === area
          return (
            <HrefLink key={area} href={navigation.href(team.id, area)} onClick={close} aria-current={current ? 'page' : undefined} className={cn('sidebar-link', current && 'sidebar-current')}>
              <Icon aria-hidden /><span className="truncate">{label}</span>
              {area === 'issues' ? <span className="sidebar-count" title={t('tracker.project.openCount', { count: team.openIssueCount })}>{team.openIssueCount.toLocaleString(language)}</span> : null}
            </HrefLink>
          )
        })}
      </div>
    </div>
  )
}

export function openTeamSearch() {
  setUi({ palette: true, paletteStart: 'openTeam' })
}

const menuItem = 'sidebar-link w-full cursor-pointer outline-none data-[highlighted]:bg-stone-100'

export function WorkspaceMenu({ workspace, close, shortcuts }: { workspace: Workspace; close: () => void; shortcuts: () => void }) {
  const { t } = useText()
  const name = workspace.name === workspace.id ? workspace.key : workspace.name
  return (
    <div className="flex shrink-0 items-center gap-1 px-3 pt-3 pb-2.5">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button type="button" title={workspace.name} className="flex min-w-0 flex-1 items-center gap-2 rounded-md p-1.5 text-left text-[15px] font-semibold tracking-tight hover:bg-stone-200/60 data-[state=open]:bg-stone-200/60">
            <span className="grid size-6 shrink-0 place-items-center rounded-[7px] bg-stone-800 text-white"><Layers aria-hidden className="size-4" /></span>
            <span className="truncate">{name}</span><ChevronDown aria-hidden className="size-3.5 shrink-0 text-stone-500" />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="start" sideOffset={4} className="z-50 w-64 rounded-xl border border-line bg-white p-1.5 shadow-lg animate-pop-in">
            <DropdownMenu.Label className="block px-2.5 py-2">
              <span className="block truncate text-sm font-medium">{workspace.name}</span>
              <span className="text-xs text-stone-500">{t('tracker.settings.workspace')} · {workspace.key}</span>
            </DropdownMenu.Label>
            <DropdownMenu.Separator className="my-1 border-b border-line" />
            <DropdownMenu.Item asChild><HrefLink href={paths.settingsWorkspace} className={menuItem} onClick={close}><Settings aria-hidden />{t('tracker.nav.workspaceSettings')}</HrefLink></DropdownMenu.Item>
            <DropdownMenu.Item asChild><HrefLink href={paths.teams} className={menuItem} onClick={close}><Users aria-hidden />{t('tracker.team.plural')}</HrefLink></DropdownMenu.Item>
            <DropdownMenu.Item className={menuItem} onSelect={() => { close(); openTeamSearch() }}><Search aria-hidden />{t('tracker.teams.search')}<Kbd className="ml-auto">O T</Kbd></DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 border-b border-line" />
            <DropdownMenu.Item className={menuItem} onSelect={shortcuts}><Keyboard aria-hidden />{t('tracker.nav.shortcuts')}</DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      <button type="button" aria-label={t('tracker.palette.title')} title={`${t('tracker.palette.title')} (${MOD_KEY}K)`} className="sidebar-tool" onClick={() => { close(); setUi({ palette: true, paletteStart: 'root' }) }}><Search aria-hidden /></button>
      <button type="button" aria-label={t('tracker.nav.newIssue')} title={`${t('tracker.nav.newIssue')} (C)`} className="sidebar-tool" onClick={() => { close(); setUi({ newIssue: {} }) }}><SquarePen aria-hidden /></button>
    </div>
  )
}

export function Shortcuts({ close }: { close: () => void }) {
  const { t } = useText()
  const keys = [['O T', t('tracker.teams.search')], [`${MOD_KEY} K`, t('tracker.palette.title')], ['C', t('tracker.nav.newIssue')], ['/', t('tracker.filter.search')], ['G I', t('tracker.nav.inbox')], ['G S', t('tracker.nav.sprints')], ['⇧ R', t('tracker.nav.report')]]
  return (
    <Dialog open onOpenChange={close} title={t('tracker.nav.shortcuts')}>
      {keys.map(([key, title]) => <div key={key} className="flex items-center justify-between py-1.5">{title}<Kbd>{key}</Kbd></div>)}
    </Dialog>
  )
}

export function RecentIssues({ close }: { close: () => void }) {
  const { t } = useText()
  const { data, error, refetch } = useQuery(issuePreviewQuery({}, 'updated', 10))
  return (
    <Dialog open onOpenChange={close} title={t('tracker.nav.recent')}>
      {error ? <LoadFailed error={error} onRetry={() => void refetch()} /> : !data ? <Loading /> : data.items.length ? data.items.map((issue) => (
        <HrefLink key={issue.id} href={paths.issue(issue.identifier)} onClick={close} className="sidebar-link">
          <span className="shrink-0 text-xs text-stone-500">{issue.identifier}</span><span className="truncate">{issue.title}</span>
        </HrefLink>
      )) : t('tracker.list.emptyTitle')}
    </Dialog>
  )
}
