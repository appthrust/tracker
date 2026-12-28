// The one team responsible for an issue, chosen in the new issue dialog, the
// bug report and the issue detail. Independent of the assignee and the project:
// a pick changes nothing else and grants no access. Active teams are offered;
// an archived one shows only while the issue still has it. Teams are created
// and joined on their own page, never from here.
import { ChevronsUpDown, CircleDashed, UsersRound } from 'lucide-react'
import type { ReactNode } from 'react'
import type { IssueSummary, Team } from '../../api/tracker'
import { useText } from '../../i18n'
import { paths } from '../../routes/paths'
import { cn, HrefLink, Picker, type PickerOption } from '../../ui'
import { FieldTrigger } from '../issues/projects'
import { useIssueEditor } from '../issues/properties'
import { useReference } from '../issues/use-reference'

/** Picker and Filter value for "no team"; never a team id. */
export const NO_TEAM = 'none'

/** Active teams plus the archived ones in `keep` (an issue's current team, a saved filter's), marked as archived. */
export function teamOptions(teams: readonly Team[], keep: readonly string[], archivedLabel: string): PickerOption[] {
  return teams
    .filter((team) => !team.archived || keep.includes(team.id))
    .map((team) => ({ value: team.id, label: team.name, icon: <UsersRound className="text-stone-500" />, detail: team.archived ? archivedLabel : undefined }))
}

/** `children` is the trigger (one focusable element that forwards Radix's props). */
function TeamPicker({ value, onChange, children }: { value: string | null; onChange: (teamId: string | null) => void; children: ReactNode }) {
  const { t } = useText()
  const { teams, activeTeams } = useReference()
  const options: PickerOption[] = [
    {
      value: NO_TEAM,
      label: t('tracker.team.none'),
      icon: <CircleDashed className="text-stone-400" />,
      description: activeTeams.length === 0 ? t('tracker.property.teamCreateHint') : undefined,
    },
    ...teamOptions(teams, value ? [value] : [], t('tracker.project.archived')),
  ]
  return (
    <Picker
      label={t('tracker.property.chooseTeam')}
      options={options}
      selected={[value ?? NO_TEAM]}
      onPick={(picked) => {
        const teamId = picked === NO_TEAM ? null : picked
        if (teamId !== value) onChange(teamId)
      }}
      empty={t('tracker.property.teamNoMatch')}
    >
      {children}
    </Picker>
  )
}

/** Icon, name and archived mark of the current choice; `name` also goes into the trigger's accessible name. */
function useTeamValue(teamId: string | null) {
  const { t } = useText()
  const { teamById } = useReference()
  const team = teamId ? teamById.get(teamId) : undefined
  const name = teamId ? (team?.name ?? t('tracker.team.unknown')) : t('tracker.team.none')
  const archived = team?.archived ? t('tracker.project.archived') : undefined
  const content = (
    <>
      {teamId ? <UsersRound aria-hidden className="size-3.5 shrink-0 text-stone-500" /> : <CircleDashed aria-hidden className="size-3.5 shrink-0 text-stone-400" />}
      <span className={cn('min-w-0 truncate', !team && 'text-stone-500')}>{name}</span>
      {archived ? <span className="shrink-0 text-[11px] text-stone-500">{archived}</span> : null}
    </>
  )
  return { label: `${t('tracker.team.label')}: ${name}${archived ? ` (${archived})` : ''}`, content }
}

/** Form control (new issue dialog, bug report). */
export function TeamField({ id, value, onChange }: { id: string; value: string | null; onChange: (teamId: string | null) => void }) {
  const { label, content } = useTeamValue(value)
  return (
    <TeamPicker value={value} onChange={onChange}>
      {/* The field's <label> alone would hide the current team from assistive technology. */}
      <FieldTrigger id={id} aria-label={label}>
        {content}
        <ChevronsUpDown aria-hidden className="ml-auto size-3.5 shrink-0 text-stone-400" />
      </FieldTrigger>
    </TeamPicker>
  )
}

export function TeamLink({ id }: { id: string }) {
  const { t } = useText()
  const team = useReference().teamById.get(id)
  if (!team) return null
  return (
    <HrefLink href={paths.team(id)} title={`${t('tracker.team.label')}: ${team.name}`} draggable={false} className="inline-flex min-w-0 max-w-32 items-center gap-1 text-[11px] text-stone-600 hover:underline">
      <UsersRound aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{team.name}</span>
    </HrefLink>
  )
}

/** Property row of the issue detail; same look as the other rows (issues/properties.tsx). */
export function IssueTeamPicker({ issue }: { issue: IssueSummary }) {
  const { update } = useIssueEditor()
  const { label, content } = useTeamValue(issue.teamId)
  return (
    <TeamPicker value={issue.teamId} onChange={(teamId) => update({ id: issue.id, input: { teamId } })}>
      <button
        type="button"
        aria-label={label}
        title={label}
        className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-stone-800 hover:bg-stone-100 data-[state=open]:bg-stone-100"
      >
        {content}
      </button>
    </TeamPicker>
  )
}
