// Who is in a team and how others get in: joining and leaving (the caller's
// own membership only), the member list and the link to pass to people who
// already use the workspace. None of it grants or removes access.
import { useQuery } from '@tanstack/react-query'
import { Check, Copy, LogOut, UserPlus } from 'lucide-react'
import { useId, useState } from 'react'
import { teamMembersQuery, useTeamMutations } from '../../api/teams'
import type { Team } from '../../api/tracker'
import { useText } from '../../i18n'
import { paths } from '../../routes/paths'
import { ActionError, Avatar, Badge, Button, ConfirmDialog, errorDetail, errorMessageId, Loading, LoadFailed, showToast, type ButtonTone } from '../../ui'
import { useReference } from '../issues/use-reference'

/** Members listed before "Show all". */
const MEMBER_ROWS = 10

/** Reports a failed team write that has no dialog to show it in. */
export function useTeamActionFailed() {
  const { t } = useText()
  return (error: unknown) => {
    const known = errorMessageId(error)
    showToast({ tone: 'error', title: t('tracker.common.actionFailed'), detail: [known ? t(known) : undefined, errorDetail(error)].filter(Boolean).join(' ') || undefined })
  }
}

/** Join or leave, in one button that stays in place. An archived team can only be left, for good until it is restored, so that asks first. */
export function MembershipButton({ team, joinTone = 'secondary', className }: { team: Team; joinTone?: ButtonTone; className?: string }) {
  const { t } = useText()
  const { membership } = useTeamMutations()
  const failed = useTeamActionFailed()
  const [confirming, setConfirming] = useState(false)
  if (team.archived && !team.joined) return null

  const change = () =>
    membership.mutate(
      { id: team.id, joined: !team.joined },
      {
        onSuccess: (next) => {
          setConfirming(false)
          showToast({ tone: 'success', title: t(next.joined ? 'tracker.teams.joinedToast' : 'tracker.teams.leftToast', { name: next.name }) })
        },
        onError: (error) => {
          if (!confirming) failed(error)
        },
      }
    )
  return (
    <>
      <Button
        size="sm"
        tone={team.joined ? 'secondary' : joinTone}
        icon={team.joined ? <LogOut /> : <UserPlus />}
        aria-label={t(team.joined ? 'tracker.teams.leaveLabel' : 'tracker.teams.joinLabel', { name: team.name })}
        loading={membership.isPending}
        onClick={() => {
          if (!team.archived) return change()
          membership.reset()
          setConfirming(true)
        }}
        className={className}
      >
        {t(team.joined ? 'tracker.teams.leave' : 'tracker.teams.join')}
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('tracker.teams.leaveArchivedTitle', { name: team.name })}
        body={t('tracker.teams.leaveArchivedBody')}
        confirmLabel={t('tracker.teams.leave')}
        pending={membership.isPending}
        error={membership.error}
        onConfirm={change}
      />
    </>
  )
}

export function TeamMembers({ team }: { team: Team }) {
  const { t } = useText()
  const { me } = useReference()
  const members = useQuery(teamMembersQuery(team.id))
  const [showAll, setShowAll] = useState(false)
  const headingId = useId()
  const listId = useId()
  const people = members.data
  return (
    <section id="members" aria-labelledby={headingId}>
      <h2 id={headingId} className="mb-2 flex items-baseline gap-2 text-sm font-semibold text-stone-900">
        {t('tracker.teams.members')}
        {people ? <span className="text-xs font-normal text-stone-500 tabular-nums">{people.length}</span> : null}
      </h2>
      {members.isPending ? (
        <Loading />
      ) : !people ? (
        <LoadFailed error={members.error} onRetry={() => void members.refetch()} />
      ) : (
        <>
          {people.length === 0 ? (
            <p className="text-[13px] text-stone-500">{t('tracker.teams.membersEmpty')}</p>
          ) : (
            <ul id={listId} className="space-y-0.5">
              {(showAll ? people : people.slice(0, MEMBER_ROWS)).map((person) => (
                <li key={person.sub} className="flex min-h-9 flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-stone-800">
                  <Avatar person={person} size="sm" />
                  <span className="min-w-0 break-words">{person.name}</span>
                  {person.sub === me.sub ? <Badge tone="accent">{t('tracker.nav.you')}</Badge> : null}
                  {person.sub === team.creatorSub ? <Badge>{t('tracker.teams.creator')}</Badge> : null}
                </li>
              ))}
            </ul>
          )}
          {people.length > MEMBER_ROWS ? (
            <Button size="sm" tone="ghost" aria-expanded={showAll} aria-controls={listId} onClick={() => setShowAll(!showAll)} className="mt-1 -ml-2.5">
              {showAll ? t('tracker.teams.showFewerMembers') : t('tracker.teams.showAllMembers', { count: people.length })}
            </Button>
          ) : null}
          {members.isError ? <ActionError error={members.error} className="mt-2" /> : null}
        </>
      )}
    </section>
  )
}

/** The address stays visible and selectable, so it can be shared where the clipboard is blocked. */
export function ShareTeam({ team }: { team: Team }) {
  const { t } = useText()
  const [copied, setCopied] = useState(false)
  const headingId = useId()
  const url = `${location.origin}${paths.team(team.id)}`
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      showToast({ tone: 'success', title: t('tracker.issue.linkCopied') })
    } catch {
      showToast({ tone: 'error', title: t('tracker.common.actionFailed') })
    }
  }
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className="text-sm font-semibold text-stone-900">
        {t('tracker.teams.share')}
      </h2>
      <p className="mt-1 text-xs leading-relaxed text-stone-500">{t('tracker.teams.shareBody')}</p>
      <code className="mt-2 block rounded-md border border-line bg-stone-50 px-2.5 py-2 font-mono text-[12px] leading-relaxed break-all text-stone-700 select-all">{url}</code>
      <Button size="sm" icon={copied ? <Check /> : <Copy />} onClick={() => void copy()} className="mt-2">
        {t('tracker.issue.copyLink')}
      </Button>
    </section>
  )
}
