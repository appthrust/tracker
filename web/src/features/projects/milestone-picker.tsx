// The one milestone of an issue, chosen in the new issue dialog, the bug report
// and the issue detail. Milestones belong to a project: without one there is
// nothing to choose, and an archived project's can only be cleared. They are
// created on the project's page, never from here.
import { useQuery } from '@tanstack/react-query'
import { ChevronsUpDown, CircleDashed, Diamond } from 'lucide-react'
import type { ReactNode } from 'react'
import { milestonesQuery } from '../../api/project-delivery'
import type { IssueSummary, Milestone } from '../../api/tracker'
import { useText } from '../../i18n'
import { cn, Picker, type PickerOption } from '../../ui'
import { FieldTrigger } from '../issues/projects'
import { useIssueEditor } from '../issues/properties'
import { useReference } from '../issues/use-reference'
import { formatCalendarDay, NO_MILESTONE } from './milestone-rules'

export function milestoneOptions(milestones: readonly Milestone[], locale: string): PickerOption[] {
  return milestones.map((milestone) => ({
    value: milestone.id,
    label: milestone.name,
    icon: <Diamond className="text-stone-500" />,
    detail: milestone.targetDate ? formatCalendarDay(milestone.targetDate, locale) : undefined,
  }))
}

/** `children` is the trigger (one focusable element that forwards Radix's props). */
function MilestonePicker({ projectId, value, onChange, children }: { projectId: string; value: string | null; onChange: (milestoneId: string | null) => void; children: ReactNode }) {
  const { t, locale } = useText()
  const { projectById } = useReference()
  const { data: milestones, isError } = useQuery(milestonesQuery(projectId))
  const archived = projectById.get(projectId)?.archived ?? false
  const note = !milestones
    ? t(isError ? 'tracker.milestone.loadFailed' : 'tracker.common.loading')
    : archived
      ? t('tracker.milestone.archivedClear')
      : milestones.length === 0
        ? t('tracker.milestone.createHint')
        : undefined
  const options: PickerOption[] = [
    { value: NO_MILESTONE, label: t('tracker.milestone.none'), icon: <CircleDashed className="text-stone-400" />, description: note },
    ...milestoneOptions((milestones ?? []).filter((milestone) => !archived || milestone.id === value), locale),
  ]
  return (
    <Picker
      label={t('tracker.milestone.choose')}
      options={options}
      selected={[value ?? NO_MILESTONE]}
      onPick={(picked) => {
        const milestoneId = picked === NO_MILESTONE ? null : picked
        if (milestoneId !== value) onChange(milestoneId)
      }}
      empty={t('tracker.milestone.noMatch')}
    >
      {children}
    </Picker>
  )
}

/** Icon and name of the current choice; `label` is the trigger's accessible name. */
function useMilestoneValue(projectId: string | null, milestoneId: string | null) {
  const { t } = useText()
  const { data, isLoading } = useQuery(milestonesQuery(projectId))
  const milestone = data?.find((candidate) => candidate.id === milestoneId)
  const name = !milestoneId ? t('tracker.milestone.none') : (milestone?.name ?? t(isLoading ? 'tracker.common.loading' : 'tracker.milestone.unknown'))
  const content = (
    <>
      {milestoneId ? <Diamond aria-hidden className="size-3.5 shrink-0 text-stone-500" /> : <CircleDashed aria-hidden className="size-3.5 shrink-0 text-stone-400" />}
      <span className={cn('min-w-0 truncate', !milestone && 'text-stone-500')}>{name}</span>
    </>
  )
  return { label: `${t('tracker.milestone.label')}: ${name}`, content }
}

/** Form control (new issue dialog, bug report); disabled until a project is chosen. The form clears `value` when its project changes. */
export function MilestoneField({ id, projectId, value, onChange }: { id: string; projectId: string | null; value: string | null; onChange: (milestoneId: string | null) => void }) {
  const { label, content } = useMilestoneValue(projectId, value)
  const inside = (
    <>
      {content}
      <ChevronsUpDown aria-hidden className="ml-auto size-3.5 shrink-0 text-stone-400" />
    </>
  )
  if (!projectId) {
    return (
      <FieldTrigger id={id} aria-label={label} aria-describedby={`${id}-hint`} disabled className="disabled:cursor-not-allowed disabled:bg-stone-100 disabled:hover:border-stone-300">
        {inside}
      </FieldTrigger>
    )
  }
  return (
    <MilestonePicker projectId={projectId} value={value} onChange={onChange}>
      {/* The field's <label> alone would hide the current milestone from assistive technology. */}
      <FieldTrigger id={id} aria-label={label}>
        {inside}
      </FieldTrigger>
    </MilestonePicker>
  )
}

/**
 * The form's milestone: `chosen` only while `projectId` has it. Another
 * project's, or one deleted while the form was open, counts as none; until the
 * list loads the choice stands and the server decides.
 */
export function useMilestoneChoice(projectId: string | null, chosen: string | null): string | null {
  const { data } = useQuery(milestonesQuery(projectId))
  if (!projectId || !chosen) return null
  return !data || data.some((milestone) => milestone.id === chosen) ? chosen : null
}

/** Property row of the issue detail; same look as the other rows (issues/properties.tsx). */
export function IssueMilestonePicker({ issue }: { issue: IssueSummary }) {
  const { t } = useText()
  const { projectById } = useReference()
  const { update } = useIssueEditor()
  const { label, content } = useMilestoneValue(issue.projectId, issue.milestoneId)
  const archived = issue.projectId ? (projectById.get(issue.projectId)?.archived ?? false) : false
  if (!issue.projectId || (archived && !issue.milestoneId)) {
    const reason = t(issue.projectId ? 'tracker.milestone.archivedNone' : 'tracker.milestone.needsProject')
    return (
      <p className="flex min-h-8 items-center gap-2 px-2 text-[13px]" title={reason}>
        {content}
        <span className="sr-only">{reason}</span>
      </p>
    )
  }
  return (
    <MilestonePicker projectId={issue.projectId} value={issue.milestoneId} onChange={(milestoneId) => update({ id: issue.id, input: { milestoneId } })}>
      <button
        type="button"
        aria-label={label}
        title={label}
        className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] text-stone-800 hover:bg-stone-100 data-[state=open]:bg-stone-100"
      >
        {content}
      </button>
    </MilestonePicker>
  )
}
