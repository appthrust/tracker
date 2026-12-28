// Create or edit a team: its name and what it takes care of. Creating joins the caller (API.md "Teams").
import { useRef, useState, type FormEvent } from 'react'
import { useTeamMutations } from '../../api/teams'
import { isTrackerError, type Team } from '../../api/tracker'
import { useText } from '../../i18n'
import { ActionError, Button, Dialog, Field, showToast, TextArea, TextInput } from '../../ui'

const TEAM_NAME_MAX = 60
const TEAM_DESCRIPTION_MAX_BYTES = 4096

/** Create (no `team`) or edit a team; `onSaved` receives the stored one. */
export function TeamFormDialog({ team, open, onOpenChange, onSaved }: { team?: Team; open: boolean; onOpenChange: (open: boolean) => void; onSaved?: (team: Team) => void }) {
  return open ? <TeamForm team={team} onOpenChange={onOpenChange} onSaved={onSaved} /> : null
}

function TeamForm({ team, onOpenChange, onSaved }: { team?: Team; onOpenChange: (open: boolean) => void; onSaved?: (team: Team) => void }) {
  const { t } = useText()
  const { create, update } = useTeamMutations()
  const mutation = team ? update : create
  const nameInput = useRef<HTMLInputElement>(null)
  const [original] = useState(team)
  const [name, setName] = useState(team?.name ?? '')
  const [description, setDescription] = useState(team?.description ?? '')
  const [submitted, setSubmitted] = useState(false)
  // The name the server refused as a duplicate; typing another one clears the error.
  const [taken, setTaken] = useState<string | null>(null)
  const trimmed = name.trim()
  const nameError = !trimmed
    ? t('tracker.form.required')
    : Array.from(trimmed).length > TEAM_NAME_MAX
      ? t('tracker.form.tooLong', { max: TEAM_NAME_MAX })
      : trimmed === taken
        ? t('tracker.teams.nameTaken')
        : undefined
  const descriptionSize = new TextEncoder().encode(description.trim()).length
  const descriptionError = descriptionSize > TEAM_DESCRIPTION_MAX_BYTES ? t('tracker.project.tooLong', { size: descriptionSize, max: TEAM_DESCRIPTION_MAX_BYTES }) : undefined

  const submit = (event: FormEvent) => {
    event.preventDefault()
    setSubmitted(true)
    if (nameError) nameInput.current?.focus()
    if (nameError || descriptionError || mutation.isPending) return
    const input = { name: trimmed, description: description.trim() }
    const callbacks = {
      onSuccess: (saved: Team) => {
        if (!team) showToast({ tone: 'success', title: t('tracker.teams.created', { name: saved.name }) })
        onOpenChange(false)
        onSaved?.(saved)
      },
      onError: (error: Error) => {
        if (!isTrackerError(error, 'conflict')) return
        setTaken(trimmed)
        nameInput.current?.focus()
      },
    }
    if (!original) return create.mutate(input, callbacks)
    const patch = {
      ...(trimmed !== original.name ? { name: trimmed } : {}),
      ...(description !== original.description ? { description: input.description } : {}),
    }
    if (!Object.keys(patch).length) return onOpenChange(false)
    update.mutate({ id: original.id, input: patch }, callbacks)
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!mutation.isPending) onOpenChange(next)
      }}
      title={team ? t('tracker.teams.edit') : t('tracker.teams.new')}
      description={team ? undefined : t('tracker.teams.createLead')}
    >
      <form noValidate onSubmit={submit} className="space-y-4">
        <Field id="team-name" label={t('tracker.view.name')} required error={submitted ? nameError : undefined}>
          <TextInput ref={nameInput} id="team-name" autoFocus autoComplete="off" value={name} invalid={submitted && Boolean(nameError)} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field id="team-description" label={t('tracker.issue.description')} hint={t('tracker.teams.descriptionHint')} error={descriptionError}>
          <TextArea id="team-description" rows={3} value={description} invalid={Boolean(descriptionError)} onChange={(event) => setDescription(event.target.value)} />
        </Field>
        {mutation.error && !isTrackerError(mutation.error, 'conflict') ? <ActionError error={mutation.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            {t('tracker.common.cancel')}
          </Button>
          <Button type="submit" tone="primary" loading={mutation.isPending}>
            {team ? t('tracker.common.save') : t('tracker.teams.createSubmit')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
