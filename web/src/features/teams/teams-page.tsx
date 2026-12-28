// `/teams`: every team in the workspace, archived ones apart, with search,
// joining and "New team". `/teams/<id>`: a team's space — its work across
// projects first, then the projects that name it as taking part (not those
// its issues happen to be in), its members and the link to share. A team says who
// takes care of work and never who may see it, so both pages show the same to
// everyone; only its creator and Admins edit, archive or restore it. While a
// team's page is open it is the shell's team scope (new issues get the team)
// and the project scope is cleared, because its work spans projects.
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Archive, ArchiveRestore, ChevronLeft, CircleDot, Pencil, Plus, Search, UsersRound } from 'lucide-react'
import { useEffect, useId, useState } from 'react'
import { projectsQuery } from '../../api/queries'
import { teamsQuery, useTeamMutations } from '../../api/teams'
import type { Team } from '../../api/tracker'
import { useText } from '../../i18n'
import { paths } from '../../routes/paths'
import { ActionError, Badge, Button, cn, ConfirmDialog, EmptyState, HrefLink, LinkButton, Loading, LoadFailed, Notice, PageHeader, Section, showToast, TextInput, useDocumentTitle } from '../../ui'
import { FILTER_INPUT_ID } from '../issues/filter-bar'
import { ProjectSwatch } from '../issues/projects'
import { useReference } from '../issues/use-reference'
import { readProjects, teamProjects } from '../projects/project-rules'
import { HealthSummary } from '../projects/project-updates'
import { setUi } from '../ui-state'
import { TeamFormDialog } from './team-form'
import { MembershipButton, ShareTeam, TeamMembers, useTeamActionFailed } from './team-membership'
import { TeamWork } from './team-work'

const HEADER = 'flex h-12 shrink-0 items-center gap-2 border-b border-line bg-white px-4 sm:px-6'
/** Participating projects listed before "Show all". */
const PROJECT_ROWS = 8

export function TeamsPage() {
  const { t } = useText()
  useDocumentTitle(t('tracker.team.plural'))
  useEffect(() => setUi({ scope: null, teamScope: null }), [])
  const navigate = useNavigate()
  const teams = useQuery(teamsQuery)
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const needle = query.trim().toLowerCase()
  const matching = teams.data?.filter((team) => `${team.name}\n${team.description}`.toLowerCase().includes(needle)) ?? []
  const active = matching.filter((team) => !team.archived)
  const archived = matching.filter((team) => team.archived)
  const newTeam = (
    <Button tone="primary" size="sm" icon={<Plus />} onClick={() => setCreating(true)}>
      {t('tracker.teams.new')}
    </Button>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className={HEADER}>
        <UsersRound aria-hidden className="size-4 shrink-0 text-stone-500" />
        <h1 className="min-w-0 truncate text-[15px] font-semibold text-stone-900">{t('tracker.team.plural')}</h1>
        <div className="ml-auto">{newTeam}</div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6">
          <p className="mb-5 max-w-prose text-sm text-stone-500">{t('tracker.teams.lead')}</p>
          {teams.isPending ? (
            <Loading />
          ) : !teams.data ? (
            <LoadFailed error={teams.error} onRetry={() => void teams.refetch()} />
          ) : teams.data.length === 0 ? (
            <EmptyState icon={<UsersRound />} title={t('tracker.teams.emptyTitle')} body={t('tracker.teams.emptyBody')} action={newTeam} />
          ) : (
            <>
              {teams.isError ? <ActionError error={teams.error} className="mb-4" /> : null}
              <div className="relative mb-6">
                <label htmlFor={FILTER_INPUT_ID} className="sr-only">
                  {t('tracker.teams.search')}
                </label>
                <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-stone-400" />
                <TextInput
                  id={FILTER_INPUT_ID}
                  type="search"
                  autoComplete="off"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t('tracker.teams.searchPlaceholder')}
                  className="pl-9"
                  aria-describedby={undefined}
                />
                <p role="status" className="sr-only">
                  {needle ? t('tracker.teams.matches', { count: matching.length }) : null}
                </p>
              </div>
              {needle && matching.length === 0 ? (
                <p className="rounded-lg border border-dashed border-stone-300 px-4 py-5 text-sm break-words text-stone-500">{t('tracker.teams.noMatch', { query: query.trim() })}</p>
              ) : null}
              {active.length > 0 ? (
                <Section title={t('tracker.teams.active')}>
                  <TeamList teams={active} />
                </Section>
              ) : needle ? null : (
                <p className="rounded-lg border border-dashed border-stone-300 px-4 py-5 text-sm text-stone-500">{t('tracker.teams.noActive')}</p>
              )}
              {archived.length > 0 ? (
                <Section title={t('tracker.teams.archived')} lead={t('tracker.teams.archivedLead')}>
                  <TeamList teams={archived} />
                </Section>
              ) : null}
            </>
          )}
        </div>
      </div>
      <TeamFormDialog open={creating} onOpenChange={setCreating} onSaved={(team) => void navigate({ to: paths.team(team.id) } as never)} />
    </div>
  )
}

function TeamList({ teams }: { teams: readonly Team[] }) {
  const { t } = useText()
  return (
    <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-line bg-white">
      {teams.map((team) => (
        // The name's link is stretched over the row; the button sits above it.
        <li key={team.id} className="relative flex items-center gap-3 px-3 py-3 hover:bg-stone-50 sm:px-4">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <HrefLink
                href={paths.team(team.id)}
                className="min-w-0 text-sm font-medium break-words text-stone-900 after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent"
              >
                {team.name}
              </HrefLink>
              {team.joined ? <Badge tone="accent">{t('tracker.teams.joined')}</Badge> : null}
            </div>
            {team.description ? <p className="mt-0.5 line-clamp-2 text-[13px] break-words text-stone-600">{team.description}</p> : null}
            <TeamCounts team={team} className="mt-1.5" />
          </div>
          {/* Leaving an archived team asks first, on its own page. */}
          {team.archived ? null : <MembershipButton team={team} className="relative" />}
        </li>
      ))}
    </ul>
  )
}

function TeamCounts({ team, className }: { team: Team; className?: string }) {
  const { t } = useText()
  return (
    <p className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-500 tabular-nums', className)}>
      <span className="inline-flex items-center gap-1">
        <UsersRound aria-hidden className="size-3.5" />
        {t('tracker.teams.memberCount', { count: team.memberCount })}
      </span>
      <span className="inline-flex items-center gap-1">
        <CircleDot aria-hidden className="size-3.5" />
        {t('tracker.project.openCount', { count: team.openIssueCount })}
      </span>
    </p>
  )
}

export function TeamPage({ teamId }: { teamId: string }) {
  const { t } = useText()
  // A shared link may name a team created after this browser last read the list, so "not found" waits for a fresh answer.
  const teams = useQuery({ ...teamsQuery, refetchOnMount: 'always' })
  const team = teams.data?.find((candidate) => candidate.id === teamId)
  useDocumentTitle(team?.name ?? t('tracker.team.label'))
  const teamScope = team && !team.archived ? team.id : null
  useEffect(() => {
    setUi({ scope: null, teamScope })
    return () => setUi({ teamScope: null })
  }, [teamScope])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className={HEADER}>
        <HrefLink href={paths.teams} className="-ml-1 inline-flex min-h-10 items-center gap-1 rounded text-[13px] font-medium text-stone-600 hover:text-stone-900 hover:underline">
          <ChevronLeft aria-hidden className="size-4" />
          {t('tracker.team.plural')}
        </HrefLink>
        {team && !team.archived ? (
          <Button tone={team.joined ? 'primary' : 'secondary'} size="sm" icon={<Plus />} onClick={() => setUi({ newIssue: { teamId: team.id } })} className="ml-auto">
            {t('tracker.nav.newIssue')}
          </Button>
        ) : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
          {teams.isError ? team ? <ActionError error={teams.error} className="mb-4" /> : <LoadFailed error={teams.error} onRetry={() => void teams.refetch()} /> : null}
          {team ? (
            <TeamSpace team={team} />
          ) : teams.isError ? null : teams.isFetchedAfterMount ? (
            <EmptyState
              icon={<UsersRound />}
              heading="h1"
              title={t('tracker.teams.missingTitle')}
              body={t('tracker.teams.missingBody')}
              action={<LinkButton href={paths.teams}>{t('tracker.teams.backToList')}</LinkButton>}
            />
          ) : (
            <Loading />
          )}
        </div>
      </div>
    </div>
  )
}

function TeamSpace({ team }: { team: Team }) {
  const { t } = useText()
  const { me } = useReference()
  const canManage = me.isAdmin || me.sub === team.creatorSub
  return (
    <>
      <PageHeader
        title={team.name}
        lead={team.description ? <p className="break-words whitespace-pre-wrap text-stone-600">{team.description}</p> : undefined}
        actions={
          <>
            <MembershipButton team={team} joinTone="primary" />
            {canManage ? <ManageTeam team={team} /> : null}
          </>
        }
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {team.joined ? <Badge tone="accent">{t('tracker.teams.joined')}</Badge> : null}
          {team.archived ? <Badge>{t('tracker.project.archived')}</Badge> : null}
          <TeamCounts team={team} />
        </div>
      </PageHeader>
      {team.archived ? (
        <Notice title={t('tracker.teams.archivedTitle')} className="mb-6">
          {t('tracker.teams.archivedBody')}
        </Notice>
      ) : null}
      <div className="grid gap-x-10 gap-y-10 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <TeamWork team={team} />
        <aside aria-label={t('tracker.team.label')} className="min-w-0 space-y-8 border-t border-line pt-6 lg:border-t-0 lg:pt-0">
          <TeamProjects team={team} />
          <TeamMembers team={team} />
          {/* The link invites people to join, which an archived team does not allow. */}
          {team.archived ? null : <ShareTeam team={team} />}
        </aside>
      </div>
    </>
  )
}

function TeamProjects({ team }: { team: Team }) {
  const { t } = useText()
  const query = useQuery({ ...projectsQuery, select: readProjects })
  const [showAll, setShowAll] = useState(false)
  const headingId = useId()
  const listId = useId()
  const projects = query.data ? teamProjects(query.data, team.id) : undefined
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="mb-2 flex items-baseline gap-2 text-sm font-semibold text-stone-900">
        {t('tracker.project.ofTeam')}
        {projects ? <span className="text-xs font-normal text-stone-500 tabular-nums">{projects.length}</span> : null}
      </h2>
      {query.isPending ? (
        <Loading />
      ) : !projects ? (
        <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {projects.length === 0 ? (
            <p className="text-[13px] text-stone-500">{t(team.archived ? 'tracker.project.ofTeamEmptyArchived' : 'tracker.project.ofTeamEmpty')}</p>
          ) : (
            <ul id={listId} className="-mx-2">
              {(showAll ? projects : projects.slice(0, PROJECT_ROWS)).map((project) => (
                <li key={project.id}>
                  <HrefLink href={paths.project(project.id)} className="flex min-h-11 items-start gap-2 rounded-md px-2 py-1.5 text-[13px] text-stone-800 hover:bg-stone-100">
                    <ProjectSwatch color={project.color} className="mt-1" />
                    <span className="min-w-0 flex-1">
                      <span className="block break-words">{project.name}</span>
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                        <HealthSummary project={project} />
                        {project.archived ? <Badge>{t('tracker.project.archived')}</Badge> : null}
                      </span>
                    </span>
                  </HrefLink>
                </li>
              ))}
            </ul>
          )}
          {projects.length > PROJECT_ROWS ? (
            <Button size="sm" tone="ghost" aria-expanded={showAll} aria-controls={listId} onClick={() => setShowAll(!showAll)} className="mt-1 -ml-2.5">
              {showAll ? t('tracker.project.ofTeamFewer') : t('tracker.project.ofTeamAll', { count: projects.length })}
            </Button>
          ) : null}
          {query.isError ? <ActionError error={query.error} className="mt-2" /> : null}
        </>
      )}
    </section>
  )
}

/** Edit, and archive or restore in one button so focus has a place to return to. */
function ManageTeam({ team }: { team: Team }) {
  const { t } = useText()
  const { update } = useTeamMutations()
  const failed = useTeamActionFailed()
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const restore = () =>
    update.mutate(
      { id: team.id, input: { archived: false } },
      { onSuccess: (next) => showToast({ tone: 'success', title: t('tracker.teams.restoredToast', { name: next.name }) }), onError: failed }
    )
  const archive = () =>
    update.mutate(
      { id: team.id, input: { archived: true } },
      {
        onSuccess: (next) => {
          setConfirming(false)
          showToast({ tone: 'success', title: t('tracker.teams.archivedToast', { name: next.name }) })
        },
      }
    )
  return (
    <>
      <Button size="sm" icon={<Pencil />} onClick={() => setEditing(true)}>
        {t('tracker.teams.edit')}
      </Button>
      <Button
        size="sm"
        tone={team.archived ? 'secondary' : 'ghost'}
        icon={team.archived ? <ArchiveRestore /> : <Archive />}
        loading={update.isPending && !confirming}
        onClick={() => {
          if (team.archived) return restore()
          update.reset()
          setConfirming(true)
        }}
      >
        {t(team.archived ? 'tracker.teams.restore' : 'tracker.teams.archive')}
      </Button>
      <TeamFormDialog team={team} open={editing} onOpenChange={setEditing} />
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('tracker.teams.archiveTitle', { name: team.name })}
        body={t('tracker.teams.archiveBody')}
        confirmLabel={t('tracker.teams.archive')}
        pending={update.isPending}
        error={update.error}
        onConfirm={archive}
      />
    </>
  )
}
