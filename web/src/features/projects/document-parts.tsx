// Pieces the document library, reader, history and editor share.
import { ChevronRight, DraftingCompass, NotebookText, Scale, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { isTrackerError, type Actor, type DocumentKind, type Project } from '../../api/tracker'
import type { MessageId } from '../../copy'
import { useText } from '../../i18n'
import { paths } from '../../routes/paths'
import { cn, formatDateTime, formatRelative, HrefLink } from '../../ui'
import { ActorAvatar, ActorName } from '../agents/actor'
import { ProjectSwatch } from '../issues/projects'
import { ProjectTabs } from './project-tabs'

export const KIND_LOOK: Record<DocumentKind, { Icon: LucideIcon; name: MessageId; hint: MessageId }> = {
  design: { Icon: DraftingCompass, name: 'tracker.doc.kindDesign', hint: 'tracker.doc.kindDesignHint' },
  decision: { Icon: Scale, name: 'tracker.doc.kindDecision', hint: 'tracker.doc.kindDecisionHint' },
  note: { Icon: NotebookText, name: 'tracker.doc.kindNote', hint: 'tracker.doc.kindNoteHint' },
}

export function KindLabel({ kind, className }: { kind: DocumentKind; className?: string }) {
  const { t } = useText()
  const { Icon, name } = KIND_LOOK[kind]
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-1 text-xs font-medium whitespace-nowrap text-stone-600', className)}>
      <Icon aria-hidden className="size-3.5 text-stone-400" />
      {t(name)}
    </span>
  )
}

/** "Last edited [badge] Sam Rivera 3 hours ago"; `exact` writes the date out and keeps the age in the tooltip. */
export function Attribution({ label, actor, at, exact = false }: { label?: string; actor: Actor; at: string; exact?: boolean }) {
  const { locale } = useText()
  const [shown, tooltip] = exact ? [formatDateTime(at, locale), formatRelative(at, locale)] : [formatRelative(at, locale), formatDateTime(at, locale)]
  return (
    <span className="inline-flex max-w-full min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-stone-500">
      {label ? <span>{label}</span> : null}
      <ActorAvatar actor={actor} />
      <ActorName actor={actor} owner={exact} className="text-stone-700" />
      <time dateTime={at} title={tooltip} className="tabular-nums">
        {shown}
      </time>
    </span>
  )
}

/**
 * Header, project tabs and the scrolling column. In the library the title
 * follows the project; elsewhere it follows a link back to the library, or is
 * absent until the document is known.
 * `heading`: the title is the page's h1 (the reader has its own in the text).
 */
export function DocumentsFrame({ project, title, library = false, heading = true, actions, busy, children }: { project: Project; title?: string; library?: boolean; heading?: boolean; actions?: ReactNode; busy?: boolean; children: ReactNode }) {
  const { t } = useText()
  const Title = heading ? 'h1' : 'span'
  const crumb = 'min-w-0 truncate rounded text-[13px] text-stone-500 hover:text-stone-900 hover:underline'
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-white px-4 sm:px-6">
        {library ? (
          // From `lg` the tabs below name the project.
          <span className="flex min-w-0 items-center gap-2 lg:hidden">
            <ProjectSwatch color={project.color} />
            <HrefLink href={paths.project(project.id)} className={cn(crumb, 'max-w-28 sm:max-w-52')}>
              {project.name}
            </HrefLink>
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-stone-400" />
          </span>
        ) : (
          <>
            <HrefLink href={paths.documents(project.id)} className={cn(crumb, 'sm:shrink-0', heading && 'max-sm:hidden')}>
              {t('tracker.nav.documents')}
            </HrefLink>
            {title ? <ChevronRight aria-hidden className="size-3.5 shrink-0 text-stone-400 max-sm:hidden" /> : null}
          </>
        )}
        {title ? (
          <Title className={cn('min-w-0 truncate', library && 'shrink-0', heading ? 'text-[15px] font-semibold text-stone-900' : 'text-[13px] text-stone-700 max-sm:hidden')} title={title}>
            {title}
          </Title>
        ) : null}
        {actions ? <div className="ml-auto flex shrink-0 items-center gap-1.5">{actions}</div> : null}
      </header>
      <ProjectTabs projectId={project.id} current="documents" />
      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={busy || undefined}>
        <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6">{children}</div>
      </div>
    </div>
  )
}

/** The server refused a write because the document or its project is no longer as the page showed it. */
export function isConflict(error: unknown): boolean {
  return isTrackerError(error) && error.status === 409
}
