// Project choice everywhere an issue gets one (new issue, bug report, detail
// sidebar, row chips), the list/board scope switcher, and the create/edit
// form the project pages share. The first two are searchable
// pickers over the active projects with "No project" and an inline
// "Create project…": with words typed in the search it creates that project
// at once, with an empty search it opens the create dialog. A new project is
// picked (or scoped to) as soon as it exists.
import { ChevronsUpDown, CircleDashed, Layers, Plus } from 'lucide-react'
import { useRef, useState, type ButtonHTMLAttributes, type FormEvent, type ReactNode, type Ref } from 'react'
import { useProjectMutations } from '../../api/queries'
import type { LabelColor, Person, Project, ProjectPhase } from '../../api/tracker'
import type { MessageId } from '../../copy'
import { useText, type Translate } from '../../i18n'
import { PROJECT_DESCRIPTION_MAX_BYTES, PROJECT_NAME_MAX } from '../../model/issues'
import { ActionError, Button, cn, Dialog, errorDetail, errorMessageId, Field, Picker, SelectInput, showToast, TextArea, TextInput, type PickerOption } from '../../ui'
import { LeadField, ProjectTeamsField } from '../projects/ownership'
import { PROJECT_OUTCOME_MAX_BYTES, PROJECT_PHASES, projectChanges, startsAfterTarget, type ProjectSummary } from '../projects/project-rules'
import { useReference } from './use-reference'
import { COLOR_DOT, ColorSelect, LABEL_COLORS } from './visuals'

/** Picker values that are not project ids. `none` doubles as the Filter value for "no project". */
export const NO_PROJECT = 'none'
const ALL_PROJECTS = '__all'
const CREATE_PROJECT = '__create'

/** Phase names; `none` is a project nobody has set a phase on. */
export const PHASE_TEXT: Record<ProjectPhase | 'none', MessageId> = {
  planned: 'tracker.sprint.state.planned',
  active: 'tracker.project.phaseActive',
  completed: 'tracker.category.completed',
  none: 'tracker.project.phaseNone',
}

/** The first palette color no active project uses yet (gray when all are taken), so new projects tell apart. */
export function nextProjectColor(projects: readonly Project[]): LabelColor {
  const used = new Set(projects.filter((project) => !project.archived).map((project) => project.color))
  return LABEL_COLORS.find((color) => color !== 'gray' && !used.has(color)) ?? 'gray'
}

/** Projects use square swatches; labels use round dots. */
export function ProjectSwatch({ color, className }: { color: string; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-2.5 shrink-0 rounded-[3px]', COLOR_DOT[(color in COLOR_DOT ? color : 'gray') as LabelColor], className)} />
}

/** Color swatch and name, as on list rows and board cards. */
export function ProjectPill({ project }: { project: Project }) {
  return (
    <span className={cn('inline-flex h-5 max-w-36 shrink-0 items-center gap-1 rounded-md border border-line bg-white px-1.5 text-[11px] font-medium text-stone-600', project.archived && 'text-stone-400')}>
      <ProjectSwatch color={project.color} className="size-2" />
      <span className="truncate">{project.name}</span>
    </span>
  )
}

/**
 * "No project" (when `none`), the active projects plus the `current` archived one, and the create entry, filtered by `query`.
 * Issue pickers list "No project" first (the usual reset); the scope switcher lists it after the projects.
 */
function projectOptions(
  t: Translate,
  projects: readonly Project[],
  query: string,
  { none, noneLast = false, current, counts = false }: { none: boolean; noneLast?: boolean; current: string | null; counts?: boolean }
): PickerOption[] {
  const typed = query.trim()
  const needle = typed.toLowerCase()
  const matches = (text: string) => !needle || text.toLowerCase().includes(needle)
  const noneOptions: PickerOption[] = none && matches(t('tracker.project.none')) ? [{ value: NO_PROJECT, label: t('tracker.project.none'), icon: <CircleDashed className="text-stone-400" /> }] : []
  const projectItems: PickerOption[] = projects
    .filter((project) => (!project.archived || project.id === current) && matches(project.name))
    .map((project) => ({
      value: project.id,
      label: project.name,
      icon: <ProjectSwatch color={project.color} />,
      detail: project.archived ? t('tracker.project.archived') : counts ? String(project.openIssueCount) : undefined,
    }))
  const createOptions: PickerOption[] =
    !typed || !projects.some((project) => project.name === typed)
      ? [{ value: CREATE_PROJECT, label: typed ? t('tracker.project.createNamed', { name: typed }) : t('tracker.project.create'), icon: <Plus className="text-stone-500" /> }]
      : []
  return noneLast ? [...projectItems, ...noneOptions, ...createOptions] : [...noneOptions, ...projectItems, ...createOptions]
}

/** Creates a project named from the search words, else opens the dialog; `onCreated` receives the new project. */
function useProjectCreation(onCreated: (project: Project) => void) {
  const { t } = useText()
  const { projects } = useReference()
  const { create } = useProjectMutations()
  const [dialog, setDialog] = useState(false)
  const start = (typed: string) => {
    const name = typed.trim()
    if (!name) return setDialog(true)
    // The promise settles even if the picker's owner (a list row) unmounts meanwhile; per-call `mutate` callbacks would not.
    void create.mutateAsync({ name, color: nextProjectColor(projects) }).then(
      (project) => {
        showToast({ tone: 'success', title: t('tracker.project.created', { name: project.name }) })
        onCreated(project)
      },
      (error: unknown) => {
        const known = errorMessageId(error)
        showToast({ tone: 'error', title: t('tracker.project.createFailed'), detail: [known ? t(known) : undefined, errorDetail(error)].filter(Boolean).join(' ') || undefined })
      }
    )
  }
  const element = <CreateProjectDialog open={dialog} onOpenChange={setDialog} onCreated={onCreated} />
  return { start, element }
}

/**
 * Single project choice for an issue: `value` null = no project. `children` is
 * the trigger (one focusable element that forwards Radix's props).
 */
export function ProjectPicker({
  value,
  onChange,
  children,
  align = 'start',
}: {
  value: string | null
  onChange: (projectId: string | null) => void
  children: ReactNode
  align?: 'start' | 'end'
}) {
  const { t } = useText()
  const { projects } = useReference()
  const [query, setQuery] = useState('')
  const creation = useProjectCreation((project) => onChange(project.id))
  return (
    <>
      <Picker
        label={t('tracker.project.choose')}
        options={projectOptions(t, projects, query, { none: true, current: value })}
        selected={[value ?? NO_PROJECT]}
        onQueryChange={setQuery}
        onPick={(picked) => {
          if (picked === CREATE_PROJECT) return creation.start(query)
          onChange(picked === NO_PROJECT ? null : picked)
        }}
        empty={t('tracker.project.noMatch')}
        align={align}
      >
        {children}
      </Picker>
      {creation.element}
    </>
  )
}

/** Form control look for a ProjectPicker trigger (new issue dialog, bug report). */
export function ProjectField({ id, value, onChange }: { id: string; value: string | null; onChange: (projectId: string | null) => void }) {
  const { t } = useText()
  const { projectById } = useReference()
  const project = value ? projectById.get(value) : undefined
  return (
    <ProjectPicker value={value} onChange={onChange}>
      <FieldTrigger id={id}>
        {project ? <ProjectSwatch color={project.color} /> : <CircleDashed aria-hidden className="size-3.5 shrink-0 text-stone-400" />}
        <span className={cn('min-w-0 flex-1 truncate text-left', !project && 'text-stone-500')}>{project?.name ?? t('tracker.project.none')}</span>
        <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 text-stone-400" />
      </FieldTrigger>
    </ProjectPicker>
  )
}

/** Form control look for a picker trigger (new issue dialog, bug report). */
export function FieldTrigger({ className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      type="button"
      className={cn(
        'flex h-10 w-full items-center gap-2 rounded-md border border-stone-300 bg-white px-3 text-sm text-stone-900 shadow-xs transition-colors hover:border-stone-400 focus:border-accent focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent data-[state=open]:border-accent md:h-9',
        className
      )}
      {...rest}
    >
      {children}
    </button>
  )
}

/**
 * The list/board scope: all projects, one project, or issues without one.
 * `value` is the scoped project id or `none`, null for all; `many` > 1 when
 * the filter names several projects (shown as "N projects"). With no
 * projects yet it offers "All projects" and "Create project…" only.
 */
export function ProjectScopeSwitcher({ value, many, onChange }: { value: string | null; many: number; onChange: (scope: string | null) => void }) {
  const { t } = useText()
  const { projects, activeProjects, projectById } = useReference()
  const [query, setQuery] = useState('')
  const creation = useProjectCreation((project) => onChange(project.id))
  const project = value && value !== NO_PROJECT ? projectById.get(value) : undefined
  const label = many > 1 ? t('tracker.project.scopeMany', { count: many }) : value === null ? t('tracker.project.all') : value === NO_PROJECT ? t('tracker.project.none') : (project?.name ?? t('tracker.project.unknown'))
  const allMatches = !query.trim() || t('tracker.project.all').toLowerCase().includes(query.trim().toLowerCase())
  const options: PickerOption[] = [
    ...(allMatches ? [{ value: ALL_PROJECTS, label: t('tracker.project.all'), icon: <Layers className="text-stone-400" /> }] : []),
    ...projectOptions(t, projects, query, { none: activeProjects.length > 0 || value === NO_PROJECT, noneLast: true, current: value, counts: true }),
  ]
  return (
    <>
      <Picker
        label={t('tracker.project.scope')}
        options={options}
        selected={many > 1 ? [] : [value ?? ALL_PROJECTS]}
        onQueryChange={setQuery}
        onPick={(picked) => {
          if (picked === CREATE_PROJECT) return creation.start(query)
          onChange(picked === ALL_PROJECTS ? null : picked)
        }}
        empty={t('tracker.project.noMatch')}
      >
        <button
          type="button"
          aria-label={`${t('tracker.project.scope')}: ${label}`}
          className={cn(
            'inline-flex h-7 max-w-56 min-w-0 shrink items-center gap-1.5 rounded-md border px-2 text-[13px] font-medium shadow-xs transition-colors data-[state=open]:bg-stone-100',
            value === null && many <= 1 ? 'border-line bg-white text-stone-700 hover:bg-stone-50' : 'border-accent-line bg-accent-soft text-accent-strong hover:bg-accent-soft'
          )}
        >
          {project ? (
            <ProjectSwatch color={project.color} />
          ) : value === NO_PROJECT ? (
            <CircleDashed aria-hidden className="size-3.5 shrink-0 text-stone-400" />
          ) : (
            <Layers aria-hidden className="size-3.5 shrink-0 text-stone-400" />
          )}
          <span className="truncate">{label}</span>
          <ChevronsUpDown aria-hidden className="size-3.5 shrink-0 opacity-60" />
        </button>
      </Picker>
      {creation.element}
    </>
  )
}

/** Only the name is required; the new project goes to `onCreated` (which picks, scopes to or opens it). */
export function CreateProjectDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange: (open: boolean) => void; onCreated?: (project: Project) => void }) {
  return open ? <ProjectForm onOpenChange={onOpenChange} onCreated={onCreated} /> : null
}

/** The same form over an existing project; saving sends only the changed fields. */
export function EditProjectDialog({ project, open, onOpenChange }: { project: ProjectSummary; open: boolean; onOpenChange: (open: boolean) => void }) {
  return open ? <ProjectForm project={project} onOpenChange={onOpenChange} /> : null
}

function ProjectForm({ project, onOpenChange, onCreated }: { project?: ProjectSummary; onOpenChange: (open: boolean) => void; onCreated?: (project: Project) => void }) {
  const { t } = useText()
  const { projects } = useReference()
  const { create, update } = useProjectMutations()
  const mutation = project ? update : create
  // Changes are measured against the project as the form opened: a refetch meanwhile must not turn untouched fields into edits.
  const [original] = useState(project)
  const [name, setName] = useState(original?.name ?? '')
  const [outcome, setOutcome] = useState(original?.outcome ?? '')
  const [phase, setPhase] = useState<ProjectPhase | ''>(original?.phase ?? '')
  const [startDate, setStartDate] = useState(original?.startDate ?? '')
  const [startDateInvalid, setStartDateInvalid] = useState(false)
  const [targetDate, setTargetDate] = useState(original?.targetDate ?? '')
  const [targetDateInvalid, setTargetDateInvalid] = useState(false)
  const [lead, setLead] = useState<Person | null>(original?.lead ?? null)
  const [teamIds, setTeamIds] = useState<readonly string[]>(original?.teamIds ?? [])
  const [description, setDescription] = useState(original?.description ?? '')
  const [color, setColor] = useState<LabelColor>(() => original?.color ?? nextProjectColor(projects))
  const [submitted, setSubmitted] = useState(false)
  const startDateInput = useRef<HTMLInputElement>(null)
  const targetDateInput = useRef<HTMLInputElement>(null)
  const id = project ? 'edit-project' : 'new-project'
  const trimmed = name.trim()
  const nameError = !trimmed ? t('tracker.form.required') : Array.from(trimmed).length > PROJECT_NAME_MAX ? t('tracker.form.tooLong', { max: PROJECT_NAME_MAX }) : undefined
  const sizeError = (text: string, max: number) => {
    const size = new TextEncoder().encode(text.trim()).length
    return size > max ? t('tracker.project.tooLong', { size, max }) : undefined
  }
  const outcomeError = sizeError(outcome, PROJECT_OUTCOME_MAX_BYTES)
  const descriptionError = sizeError(description, PROJECT_DESCRIPTION_MAX_BYTES)
  const datesReversed = startsAfterTarget(startDate, targetDate)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    // The dialog can sit inside another form (the new-issue dialog); its submit must stay here.
    event.stopPropagation()
    setSubmitted(true)
    // A half-typed date reads as an empty value; saving it would silently clear the date.
    const incomplete = (input: HTMLInputElement | null, value: string) => Boolean(input?.validity.badInput) || (value !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(value))
    const startInvalid = incomplete(startDateInput.current, startDate)
    const targetInvalid = incomplete(targetDateInput.current, targetDate)
    setStartDateInvalid(startInvalid)
    setTargetDateInvalid(targetInvalid)
    if (nameError || outcomeError || descriptionError || startInvalid || targetInvalid || datesReversed || mutation.isPending) return
    if (original) {
      const input = projectChanges(original, { name, outcome, description, color, startDate, targetDate, phase, leadSub: lead?.sub ?? null, teamIds })
      if (Object.keys(input).length === 0) return onOpenChange(false)
      update.mutate({ id: original.id, input }, { onSuccess: () => onOpenChange(false) })
      return
    }
    create.mutate(
      {
        name: trimmed,
        color,
        description: description.trim() || undefined,
        outcome: outcome.trim() || undefined,
        startDate: startDate || undefined,
        targetDate: targetDate || undefined,
        phase: phase || undefined,
        leadSub: lead?.sub,
        teamIds: teamIds.length > 0 ? [...teamIds] : undefined,
      },
      {
        onSuccess: (project) => {
          onOpenChange(false)
          onCreated?.(project)
        },
      }
    )
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!mutation.isPending) onOpenChange(next)
      }}
      title={project ? t('tracker.project.editTitle') : t('tracker.project.createTitle')}
      description={project ? undefined : t('tracker.project.createLead')}
    >
      {/* Portaled, but React events still bubble to an enclosing form (new issue): its ⌘↵ must not fire from here. */}
      <form noValidate onSubmit={submit} onKeyDown={(event) => event.stopPropagation()} className="space-y-4">
        <Field id={`${id}-name`} label={t('tracker.view.name')} required error={submitted ? nameError : undefined}>
          <TextInput id={`${id}-name`} autoFocus value={name} invalid={submitted && Boolean(nameError)} onChange={(event) => setName(event.target.value)} maxLength={PROJECT_NAME_MAX * 2} />
        </Field>
        <Field id={`${id}-outcome`} label={t('tracker.project.outcome')} hint={t('tracker.project.outcomeHint')} error={outcomeError}>
          <TextArea
            id={`${id}-outcome`}
            rows={2}
            value={outcome}
            placeholder={t('tracker.project.outcomePlaceholder')}
            invalid={Boolean(outcomeError)}
            onChange={(event) => setOutcome(event.target.value)}
          />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id={`${id}-phase`} label={t('tracker.project.phase')} hint={t('tracker.project.phaseHint')} className="sm:col-span-2">
            <SelectInput id={`${id}-phase`} value={phase} onChange={(event) => setPhase(event.target.value as ProjectPhase | '')}>
              <option value="">{t(PHASE_TEXT.none)}</option>
              {PROJECT_PHASES.map((value) => (
                <option key={value} value={value}>
                  {t(PHASE_TEXT[value])}
                </option>
              ))}
            </SelectInput>
          </Field>
          <Field
            id={`${id}-start-date`}
            label={t('tracker.project.startDate')}
            hint={t('tracker.project.startDateHint')}
            error={startDateInvalid ? t('tracker.project.targetDateInvalid') : submitted && datesReversed ? t('tracker.project.startAfterTarget') : undefined}
          >
            <TextInput
              ref={startDateInput}
              id={`${id}-start-date`}
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              value={startDate}
              invalid={startDateInvalid || (submitted && datesReversed)}
              onChange={(event) => {
                setStartDate(event.target.value)
                setStartDateInvalid(false)
              }}
            />
          </Field>
          <Field id={`${id}-target-date`} label={t('tracker.project.targetDate')} hint={t('tracker.project.targetDateHint')} error={targetDateInvalid ? t('tracker.project.targetDateInvalid') : undefined}>
            <TextInput
              ref={targetDateInput}
              id={`${id}-target-date`}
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
          <LeadField id={`${id}-lead`} value={lead} onChange={setLead} archived={Boolean(project?.archived)} />
          <ProjectTeamsField id={`${id}-teams`} value={teamIds} onChange={setTeamIds} archived={Boolean(project?.archived)} />
        </div>
        <Field id={`${id}-description`} label={t('tracker.issue.description')} error={descriptionError}>
          <TextArea id={`${id}-description`} rows={3} value={description} invalid={Boolean(descriptionError)} onChange={(event) => setDescription(event.target.value)} />
        </Field>
        <div>
          <p className="text-sm font-medium text-stone-800">{t('tracker.settings.newColor')}</p>
          <div className="mt-1.5">
            <ColorSelect value={color} onChange={setColor} label={t('tracker.settings.newColor')} />
          </div>
        </div>
        {mutation.error ? <ActionError error={mutation.error} /> : null}
        <div className="flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)} disabled={mutation.isPending}>
            {t('tracker.common.cancel')}
          </Button>
          <Button type="submit" tone="primary" loading={mutation.isPending}>
            {project ? t('tracker.common.save') : t('tracker.project.createSubmit')}
          </Button>
        </div>
      </form>
    </Dialog>
  )
}
