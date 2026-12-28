import { useQuery } from '@tanstack/react-query'
import { teamMembersQuery } from '../../api/teams'
import type { Team } from '../../api/tracker'
import { useText } from '../../i18n'
import { paths } from '../../routes/paths'
import { Avatar, cn, HrefLink, initialsOf } from '../../ui'

const colors = ['bg-indigo-500', 'bg-teal-600', 'bg-orange-500', 'bg-sky-600', 'bg-rose-500', 'bg-violet-500']

/** Team IDs are stable across renames and changes to the membership list. */
export function TeamMark({ team }: { team: Team }) {
  let hash = 0
  for (let i = 0; i < team.id.length; i++) hash = (hash * 31 + team.id.charCodeAt(i)) >>> 0
  return (
    <span aria-hidden className={cn('inline-grid size-[18px] shrink-0 place-items-center rounded-[5px] text-[11px] font-semibold text-white uppercase', colors[hash % colors.length])}>
      {initialsOf(team.name)}
    </span>
  )
}

/** Fetch one roster for the current team, not one for each sidebar row. */
export function TeamFaces({ team }: { team: Team }) {
  const { t } = useText()
  const { data } = useQuery(teamMembersQuery(team.id))
  if (!data?.length) return null
  return (
    <HrefLink href={`${paths.team(team.id)}#members`} aria-label={t('tracker.teams.members')} title={t('tracker.teams.memberCount', { count: data.length })} className="mr-2 hidden -space-x-1.5 rounded-full lg:flex">
      {data.slice(0, 5).map((person) => <span key={person.sub} className="rounded-full ring-2 ring-white"><Avatar person={person} size="sm" /></span>)}
    </HrefLink>
  )
}
