// Who a project belongs to: one lead (a person, never an agent) and the teams
// taking part. Both are choices people make on the project; neither grants
// access nor follows from issues. Fields for the create/edit form, and the
// read-only forms the portfolio and the project page show.
import { useQuery } from '@tanstack/react-query'
import { ChevronsUpDown, CircleAlert, LoaderCircle, UserRound, UsersRound } from 'lucide-react'
import { useState } from 'react'
import { peopleQuery } from '../../api/queries'
import type { Person } from '../../api/tracker'
import { useText } from '../../i18n'
import { paths } from '../../routes/paths'
import { Avatar, cn, Field, HrefLink, Picker, type PickerOption } from '../../ui'
import { FieldTrigger } from '../issues/projects'
import { useReference } from '../issues/use-reference'
import { teamOptions } from '../teams/team-picker'
import { PROJECT_TEAMS_MAX } from './project-rules'

/** Picker values that are not a person's subject. */
const NO_LEAD = '__none'
const LOADING = '__loading'
const UNAVAILABLE = '__unavailable'

/** One person from the Directory, always including the caller and the current lead; "No lead" clears it. */
export function LeadField({ id, value, onChange, archived }: { id: string; value: Person | null; onChange: (lead: Person | null) => void; archived: boolean }) {
  const { t } = useText()
  const { me } = useReference()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const people = useQuery({ ...peopleQuery(query), enabled: open && !archived })
  const needle = query.trim().toLowerCase()
  const offered = new Map<string, Person>()
  for (const person of value ? [value, me] : [me]) if (!needle || person.name.toLowerCase().includes(needle)) offered.set(person.sub, person)
  // The Directory also matches what a name does not show, so its answers are never narrowed again here.
  for (const person of people.data?.items ?? []) offered.set(person.sub, person)
  const none = t('tracker.project.noLead')
  if (archived) {
    return (
      <Field id={id} label={t('tracker.project.lead')} hint={t('tracker.project.archivedOwners')}>
        <div className="flex min-h-9 items-center gap-2">
          <LeadName lead={value} />
          {value ? <button id={id} type="button" className="text-xs text-accent-strong hover:underline" onClick={() => onChange(null)}>{t('tracker.project.clearLead')}</button> : null}
        </div>
      </Field>
    )
  }
  const options: PickerOption[] = [
    ...(!needle || none.toLowerCase().includes(needle) ? [{ value: NO_LEAD, label: none, icon: <UserRound className="text-stone-400" /> }] : []),
    ...[...offered.values()].map((person) => ({
      value: person.sub,
      label: person.name,
      icon: <Avatar person={person} size="xs" />,
      description: person.email,
      detail: person.sub === me.sub ? t('tracker.nav.you') : undefined,
    })),
    ...(people.isPending ? [{ value: LOADING, label: t('tracker.common.loading'), icon: <LoaderCircle className="animate-spin" />, disabled: true }] : []),
    ...(people.isError || people.data?.source === 'unavailable'
      ? [{ value: UNAVAILABLE, label: t('tracker.project.directoryUnavailable'), description: t('tracker.project.directoryUnavailableHint'), icon: <CircleAlert />, disabled: true }]
      : []),
  ]
  return (
    <Field id={id} label={t('tracker.project.lead')} hint={t('tracker.project.leadHint')}>
      <Picker
        label={t('tracker.project.chooseLead')}
        options={options}
        selected={[value?.sub ?? NO_LEAD]}
        open={open}
        onOpenChange={setOpen}
        onQueryChange={setQuery}
        onPick={(picked) => onChange(picked === NO_LEAD ? null : (offered.get(picked) ?? value))}
        empty={t('tracker.picker.noPeople')}
      >
        {/* The <label> alone would hide the current choice from assistive technology. */}
        <FieldTrigger id={id} aria-label={`${t('tracker.project.lead')}: ${value?.name ?? none}`} aria-describedby={`${id}-hint`}>
          {value ? <Avatar person={value} size="xs" /> : <UserRound aria-hidden className="size-3.5 shrink-0 text-stone-400" />}
          <span className={cn('min-w-0 flex-1 truncate text-left', !value && 'text-stone-500')}>{value?.name ?? none}</span>
          <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-stone-400" />
        </FieldTrigger>
      </Picker>
    </Field>
  )
}

/** Any number of active teams up to the limit. Teams linked when the form opened stay offered, archived ones included, so removing one can be undone. */
export function ProjectTeamsField({ id, value, onChange, archived }: { id: string; value: readonly string[]; onChange: (teamIds: string[]) => void; archived: boolean }) {
  const { t } = useText()
  const { teams, activeTeams, teamById } = useReference()
  const [linked] = useState(value)
  const full = value.length >= PROJECT_TEAMS_MAX
  const nameOf = (teamId: string) => teamById.get(teamId)?.name ?? t('tracker.team.unknown')
  const options: PickerOption[] = [
    ...teamOptions(archived ? teams.filter((team) => linked.includes(team.id)) : teams, linked, t('tracker.project.archived')),
    ...linked.filter((teamId) => !teamById.has(teamId)).map((teamId) => ({ value: teamId, label: nameOf(teamId), icon: <UsersRound className="text-stone-400" /> })),
  ].map((option) => (full && !value.includes(option.value) ? { ...option, disabled: true } : option))
  const names = value.map(nameOf).join(', ') || t('tracker.project.noTeams')
  const hint = archived ? t('tracker.project.archivedOwners') : full ? t('tracker.project.teamsFull', { max: PROJECT_TEAMS_MAX }) : activeTeams.length === 0 ? t('tracker.property.teamCreateHint') : t('tracker.project.teamsHint')
  return (
    <Field id={id} label={t('tracker.project.teams')} hint={hint}>
      <Picker
        label={t('tracker.project.chooseTeams')}
        options={options}
        selected={value}
        multiple
        onPick={(teamId) => onChange(value.includes(teamId) ? value.filter((other) => other !== teamId) : [...value, teamId])}
        empty={t('tracker.property.teamNoMatch')}
      >
        <FieldTrigger id={id} aria-label={`${t('tracker.project.teams')}: ${names}`} aria-describedby={`${id}-hint`} disabled={archived && !linked.length}>
          <UsersRound aria-hidden className={cn('size-3.5 shrink-0', value.length > 0 ? 'text-stone-500' : 'text-stone-400')} />
          <span className={cn('min-w-0 flex-1 truncate text-left', value.length === 0 && 'text-stone-500')}>{names}</span>
          {value.length > 1 ? <span className="shrink-0 text-xs text-stone-500 tabular-nums">{value.length}</span> : null}
          <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-stone-400" />
        </FieldTrigger>
      </Picker>
    </Field>
  )
}

/** `labelled`: names the role for screen readers where no visible label sits beside it. */
export function LeadName({ lead, labelled = false }: { lead: Person | null; labelled?: boolean }) {
  const { t } = useText()
  if (!lead) return <span className="text-xs text-stone-500">{t('tracker.project.noLead')}</span>
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 text-xs text-stone-700">
      {labelled ? <span className="sr-only">{t('tracker.project.lead')}: </span> : null}
      <Avatar person={lead} size="xs" />
      <span className="truncate">{lead.name}</span>
    </span>
  )
}

/** The participating teams as plain text, for rows that are already one link. */
export function TeamNames({ teamIds }: { teamIds: readonly string[] }) {
  const { t } = useText()
  const { teamById } = useReference()
  if (teamIds.length === 0) return null
  const names = teamIds.map((teamId) => teamById.get(teamId)?.name ?? t('tracker.team.unknown')).join(', ')
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1 text-xs text-stone-600" title={names}>
      <UsersRound aria-hidden className="size-3.5 shrink-0 text-stone-400" />
      <span className="sr-only">{t('tracker.project.teams')}: </span>
      <span className="truncate">{names}</span>
    </span>
  )
}

export function TeamLinks({ teamIds }: { teamIds: readonly string[] }) {
  const { t } = useText()
  const { teamById } = useReference()
  if (teamIds.length === 0) return <span className="text-xs text-stone-500">{t('tracker.project.noTeams')}</span>
  return (
    <ul className="flex flex-wrap gap-1.5">
      {teamIds.map((teamId) => {
        const team = teamById.get(teamId)
        return (
          <li key={teamId} className="max-w-full min-w-0">
            <HrefLink
              href={paths.team(teamId)}
              className="flex min-h-9 max-w-full items-center gap-1.5 rounded-md border border-line px-2 text-xs text-stone-700 hover:bg-stone-50 hover:text-stone-900 md:min-h-7"
            >
              <UsersRound aria-hidden className="size-3.5 shrink-0 text-stone-400" />
              <span className="truncate">{team?.name ?? t('tracker.team.unknown')}</span>
              {team?.archived ? <span className="shrink-0 text-[11px] text-stone-500">{t('tracker.project.archived')}</span> : null}
            </HrefLink>
          </li>
        )
      })}
    </ul>
  )
}
