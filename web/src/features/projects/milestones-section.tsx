// A project's milestones on its overview: target date, description and
// work-only progress, each linking to its issues. Anyone who can edit the
// project adds and edits them; only an empty one can be deleted. An archived
// project shows them read-only.
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { milestonesQuery, useMilestoneMutations } from '../../api/project-delivery'
import { isTrackerError, type Milestone } from '../../api/tracker'
import { useText } from '../../i18n'
import { listHref, paths } from '../../routes/paths'
import { ActionError, Button, cn, Dialog, Field, HrefLink, IconButton, LinkButton, Loading, LoadFailed, Section, showToast, TextArea, TextInput } from '../../ui'
import { ProgressBar } from '../issues/visuals'
import { useToday } from '../sprints/sprint-ui'
import { setUi } from '../ui-state'
import { formatCalendarDay, isPastMilestone, MILESTONE_DESCRIPTION_MAX_BYTES, MILESTONE_NAME_MAX, milestoneChanges, NO_MILESTONE } from './milestone-rules'

const issuesHref = (projectId: string, milestone: string) => listHref(paths.issues, { filter: { milestone: [milestone] }, project: projectId })

export function MilestonesSection({ projectId, archived }: { projectId: string; archived: boolean }) {
  const { t } = useText()
  const today = useToday()
  const query = useQuery(milestonesQuery(projectId))
  const { remove } = useMilestoneMutations(projectId)
  const [form, setForm] = useState<{ milestone?: Milestone } | null>(null)
  const [deleting, setDeleting] = useState<Milestone | null>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const removed = useRef(false)
  const milestones = query.data
  // Archived while a dialog was open: close it for good, since the project takes no more milestone changes.
  if (archived && (form || deleting)) {
    setForm(null)
    setDeleting(null)
  }
  // Read live, so issues added meanwhile turn the confirmation into the explanation.
  const target = deleting ? (milestones?.find((milestone) => milestone.id === deleting.id) ?? deleting) : null

  // The deleted row took the button that opened the dialog with it; keep the keyboard in the section.
  useEffect(() => {
    if (deleting || !removed.current) return
    removed.current = false
    addButton.current?.focus()
  }, [deleting])

  return (
    <Section
      title={t('tracker.milestone.section')}
      lead={t('tracker.milestone.lead')}
      actions={
        archived ? undefined : (
          <Button ref={addButton} size="sm" icon={<Plus />} onClick={() => setForm({})}>
            {t('tracker.milestone.new')}
          </Button>
        )
      }
    >
      {!milestones ? (
        query.isError ? (
          <LoadFailed error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <Loading />
        )
      ) : (
        <>
          {query.isError ? <ActionError error={query.error} className="mb-3" /> : null}
          {milestones.length === 0 ? (
            <p className="rounded-lg border border-dashed border-stone-300 bg-white px-4 py-4 text-sm text-stone-500">{t(archived ? 'tracker.milestone.emptyArchived' : 'tracker.milestone.empty')}</p>
          ) : (
            <>
              <ul className="divide-y divide-stone-100 overflow-hidden rounded-lg border border-line bg-white">
                {milestones.map((milestone) => (
                  <MilestoneRow
                    key={milestone.id}
                    milestone={milestone}
                    projectId={projectId}
                    archived={archived}
                    today={today}
                    onEdit={() => setForm({ milestone })}
                    onDelete={() => {
                      remove.reset()
                      setDeleting(milestone)
                    }}
                  />
                ))}
              </ul>
              <HrefLink href={issuesHref(projectId, NO_MILESTONE)} className="mt-2 inline-flex min-h-10 items-center gap-1 rounded text-xs text-stone-600 hover:text-stone-900 hover:underline md:min-h-8">
                {t('tracker.milestone.withoutLink')}
                <ArrowRight aria-hidden className="size-3.5 text-stone-400" />
              </HrefLink>
            </>
          )}
        </>
      )}
      {!archived && form ? <MilestoneForm projectId={projectId} milestone={form.milestone} siblings={milestones ?? []} onConflict={() => void query.refetch()} onClose={() => setForm(null)} /> : null}
      {!archived && target ? (
        <DeleteMilestoneDialog
          milestone={target}
          projectId={projectId}
          pending={remove.isPending}
          error={remove.error}
          onClose={() => setDeleting(null)}
          onConfirm={() =>
            remove.mutate(target.id, {
              onSuccess: () => {
                removed.current = true
                setDeleting(null)
              },
              onError: () => void query.refetch(),
            })
          }
        />
      ) : null}
    </Section>
  )
}

function MilestoneRow({ milestone, projectId, archived, today, onEdit, onDelete }: { milestone: Milestone; projectId: string; archived: boolean; today: string; onEdit: () => void; onDelete: () => void }) {
  const { t, locale } = useText()
  const past = !archived && isPastMilestone(milestone, today)
  const { name, targetDate, progress } = milestone
  return (
    <li className={cn('flex flex-col gap-2 px-4 py-3 lg:grid lg:items-center lg:gap-4', archived ? 'lg:grid-cols-[minmax(0,1fr)_11rem_8.5rem]' : 'lg:grid-cols-[minmax(0,1fr)_11rem_8.5rem_auto]')}>
      <div className="min-w-0">
        <HrefLink href={issuesHref(projectId, milestone.id)} className="text-sm font-medium break-words text-stone-900 hover:underline">
          {name}
        </HrefLink>
        {milestone.description ? <Description text={milestone.description} /> : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 lg:contents">
        {targetDate ? (
          <time dateTime={targetDate} className={cn('text-xs tabular-nums', past ? 'font-medium text-busy-ink' : 'text-stone-600')}>
            {t(past ? 'tracker.project.targetPassed' : 'tracker.project.target', { date: formatCalendarDay(targetDate, locale) })}
          </time>
        ) : (
          <span className="text-xs text-stone-500">{t('tracker.project.noTarget')}</span>
        )}
        {progress.total > 0 ? <ProgressBar progress={progress} /> : <span className="text-xs text-stone-500">{t('tracker.project.noWork')}</span>}
        {archived ? null : (
          <div className="ml-auto flex items-center">
            <IconButton label={t('tracker.milestone.addIssue', { name })} icon={<Plus />} onClick={() => setUi({ newIssue: { projectId, milestoneId: milestone.id } })} />
            <IconButton label={t('tracker.milestone.editLabel', { name })} icon={<Pencil />} onClick={onEdit} />
            <IconButton label={t('tracker.milestone.deleteLabel', { name })} icon={<Trash2 />} onClick={onDelete} />
          </div>
        )}
      </div>
    </li>
  )
}

/** Plain text as written; a long one starts at two lines. */
function Description({ text }: { text: string }) {
  const { t } = useText()
  const id = useId()
  const [open, setOpen] = useState(false)
  const long = text.length > 120 || text.split('\n').length > 2
  return (
    <>
      <p id={id} className={cn('mt-0.5 text-[13px] break-words whitespace-pre-line text-stone-600', long && !open && 'line-clamp-2')}>
        {text}
      </p>
      {long ? (
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className="mt-0.5 min-h-8 rounded text-xs text-stone-500 hover:text-stone-900 hover:underline md:min-h-6">
          {t(open ? 'tracker.milestone.hideDescription' : 'tracker.milestone.showDescription')}
        </button>
      ) : null}
    </>
  )
}

/** Confirms deleting an empty milestone; one with issues explains what to do first instead. */
function DeleteMilestoneDialog({ milestone, projectId, pending, error, onConfirm, onClose }: { milestone: Milestone; projectId: string; pending: boolean; error: unknown; onConfirm: () => void; onClose: () => void }) {
  const { t } = useText()
  const { name, issueCount } = milestone
  const inUse = issueCount > 0
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
      title={t(inUse ? 'tracker.milestone.inUseTitle' : 'tracker.milestone.deleteTitle', { name })}
      footer={
        <>
          <Button onClick={onClose} disabled={pending}>
            {t(inUse ? 'tracker.common.close' : 'tracker.common.cancel')}
          </Button>
          {inUse ? (
            <LinkButton tone="primary" href={issuesHref(projectId, milestone.id)}>
              {t('tracker.milestone.seeIssues')}
            </LinkButton>
          ) : (
            <Button tone="danger" loading={pending} onClick={onConfirm}>
              {t('tracker.milestone.deleteSubmit')}
            </Button>
          )}
        </>
      }
    >
      <p>{inUse ? t('tracker.milestone.inUseBody', { count: issueCount }) : t('tracker.milestone.deleteBody')}</p>
      {error && !inUse ? <ActionError error={error} className="mt-4" /> : null}
    </Dialog>
  )
}

/** Create (no `milestone`) or edit; only the name is required and an edit sends only the changed fields. */
function MilestoneForm({ projectId, milestone, siblings, onConflict, onClose }: { projectId: string; milestone?: Milestone; siblings: readonly Milestone[]; onConflict: () => void; onClose: () => void }) {
  const { t } = useText()
  const { create, update } = useMilestoneMutations(projectId)
  const mutation = milestone ? update : create
  // Changes are measured against the milestone as the form opened: a refetch meanwhile must not turn untouched fields into edits.
  const [original] = useState(milestone)
  const [name, setName] = useState(original?.name ?? '')
  const [description, setDescription] = useState(original?.description ?? '')
  const [targetDate, setTargetDate] = useState(original?.targetDate ?? '')
  const [targetDateInvalid, setTargetDateInvalid] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const nameInput = useRef<HTMLInputElement>(null)
  const targetDateInput = useRef<HTMLInputElement>(null)
  const trimmed = name.trim()
  const nameError = !trimmed
    ? t('tracker.form.required')
    : Array.from(trimmed).length > MILESTONE_NAME_MAX
      ? t('tracker.form.tooLong', { max: MILESTONE_NAME_MAX })
      : // While saving, the refreshed list can already hold the milestone this form just created.
        !mutation.isPending && siblings.some((sibling) => sibling.id !== original?.id && sibling.name === trimmed)
        ? t('tracker.milestone.nameTaken')
        : undefined
  const descriptionSize = new TextEncoder().encode(description.trim()).length
  const descriptionError = descriptionSize > MILESTONE_DESCRIPTION_MAX_BYTES ? t('tracker.project.tooLong', { size: descriptionSize, max: MILESTONE_DESCRIPTION_MAX_BYTES }) : undefined

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    // A half-typed date reads as an empty value; saving it would silently clear the date.
    const dateInvalid = Boolean(targetDateInput.current?.validity.badInput) || (targetDate !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(targetDate))
    setTargetDateInvalid(dateInvalid)
    if (nameError) nameInput.current?.focus()
    else if (dateInvalid) targetDateInput.current?.focus()
    if (nameError || descriptionError || dateInvalid || mutation.isPending) return
    const onError = (error: Error) => {
      // Someone else may have taken the name: the refreshed list says so on the field.
      if (isTrackerError(error, 'conflict')) onConflict()
    }
    if (original) {
      const input = milestoneChanges(original, { name, description, targetDate })
      if (Object.keys(input).length === 0) return onClose()
      update.mutate({ id: original.id, input }, { onSuccess: onClose, onError })
      return
    }
    create.mutate(
      { name: trimmed, description: description.trim() || undefined, targetDate: targetDate || undefined },
      {
        onSuccess: (saved) => {
          showToast({ tone: 'success', title: t('tracker.milestone.created', { name: saved.name }) })
          onClose()
        },
        onError,
      }
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) onClose()
      }}
      title={t(original ? 'tracker.milestone.edit' : 'tracker.milestone.new')}
    >
      <form noValidate onSubmit={submit} className="space-y-4">
        <Field id="milestone-name" label={t('tracker.view.name')} required error={submitted ? nameError : undefined}>
          <TextInput
            ref={nameInput}
            id="milestone-name"
            autoFocus
            autoComplete="off"
            value={name}
            placeholder={t('tracker.milestone.namePlaceholder')}
            invalid={submitted && Boolean(nameError)}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Field id="milestone-target-date" label={t('tracker.project.targetDate')} hint={t('tracker.milestone.targetDateHint')} error={targetDateInvalid ? t('tracker.project.targetDateInvalid') : undefined}>
          <TextInput
            ref={targetDateInput}
            id="milestone-target-date"
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            value={targetDate}
            invalid={targetDateInvalid}
            onChange={(event) => {
              setTargetDate(event.target.value)
              setTargetDateInvalid(false)
            }}
          />
        </Field>
        <Field id="milestone-description" label={t('tracker.issue.description')} error={descriptionError}>
          <TextArea id="milestone-description" rows={3} value={description} invalid={Boolean(descriptionError)} onChange={(event) => setDescription(event.target.value)} />
        </Field>
        {mutation.error && !nameError ? <ActionError error={mutation.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} disabled={mutation.isPending}>
            {t('tracker.common.cancel')}
          </Button>
          <Button type="submit" tone="primary" loading={mutation.isPending}>
            {t(original ? 'tracker.common.save' : 'tracker.milestone.createSubmit')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
