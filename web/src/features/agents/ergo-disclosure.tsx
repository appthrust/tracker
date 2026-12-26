// Confirmation before an issue goes to an agent whose work leaves Tracker for
// Bedrock Ergo (`Agent.ergoDisclosure`): where it goes, what is left out, and
// the title and description exactly as they will be sent (raw text, never
// rendered Markdown). Only the confirm button assigns; the write carries the
// digest and the revision of what was shown, so the server refuses anything
// else. A change that arrives while the dialog is open has to be read first.
import { RotateCw } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useUpdateIssue } from '../../api/queries'
import type { Actor, Issue, Person } from '../../api/tracker'
import { useText } from '../../i18n'
import { ergoInputSHA256 } from '../../model/ergo'
import { ActionError, Button, Dialog, Notice } from '../../ui'

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-3 gap-y-0.5 sm:grid-cols-[8rem_1fr]">
      <dt className="text-xs leading-5 font-medium text-stone-500">{label}</dt>
      <dd className="min-w-0 text-sm text-stone-800">{children}</dd>
    </div>
  )
}

export function ErgoDisclosureDialog({ issue, agent, delegator, onClose }: { issue: Issue; agent: Actor; delegator: Person; onClose: () => void }) {
  const { t } = useText()
  const mutation = useUpdateIssue()
  const { isPending: pending } = mutation
  // What the person is reading; `issue` keeps following the 15 s refetch.
  const [reviewed, setReviewed] = useState(issue)
  // Tied to the revision it was computed from; `value` null = the browser cannot compute it.
  const [digest, setDigest] = useState<{ of: Issue; value: string | null } | null>(null)
  useEffect(() => {
    let live = true
    const settle = (value: string | null) => {
      if (live) setDigest({ of: reviewed, value })
    }
    ergoInputSHA256(reviewed.title, reviewed.description).then(settle, () => settle(null))
    return () => {
      live = false
    }
  }, [reviewed])

  const input = digest?.of === reviewed ? digest.value : undefined
  const changed = !pending && (issue.updatedAt !== reviewed.updatedAt || issue.title !== reviewed.title || issue.description !== reviewed.description)
  // Also reached when the answer to our own write was lost and a refetch shows it took effect: never offer to send again.
  const assigned = !pending && issue.assignee?.sub === agent.sub
  useEffect(() => {
    if (assigned) onClose()
  }, [assigned, onClose])

  const confirm = () => {
    if (!input || changed || assigned || pending) return
    mutation.mutate({ id: reviewed.id, input: { assigneeSub: agent.sub, expectedUpdatedAt: reviewed.updatedAt, ergoInputSHA256: input }, assignee: agent, delegator }, { onSuccess: onClose })
  }
  const review = () => {
    mutation.reset()
    setReviewed(issue)
  }

  return (
    <Dialog
      open
      size="lg"
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
      title={t('tracker.disclosure.title', { identifier: reviewed.identifier, agent: agent.name })}
      description={t('tracker.disclosure.lead')}
      footer={
        <>
          <Button onClick={onClose} disabled={pending}>
            {t('tracker.common.cancel')}
          </Button>
          <Button tone="primary" onClick={confirm} loading={pending} disabled={!input || changed}>
            {t('tracker.disclosure.confirm')}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <dl className="space-y-2.5">
          <Row label={t('tracker.disclosure.destination')}>{t('tracker.disclosure.destinationValue')}</Row>
          <Row label={t('tracker.disclosure.region')}>{t('tracker.disclosure.regionValue')}</Row>
          <Row label={t('tracker.disclosure.excluded')}>{t('tracker.disclosure.excludedValue')}</Row>
          <Row label={t('tracker.disclosure.review')}>{t('tracker.disclosure.reviewValue')}</Row>
        </dl>
        <dl className="space-y-2.5 border-t border-line pt-4">
          <Row label={t('tracker.issue.title')}>
            <span data-disclosed="title" className="font-medium break-words whitespace-pre-wrap">
              {reviewed.title}
            </span>
          </Row>
          <Row label={t('tracker.issue.description')}>
            {reviewed.description ? (
              // Focusable so a long description scrolls from the keyboard.
              <pre data-disclosed="description" tabIndex={0} role="region" aria-label={t('tracker.issue.description')} className="max-h-60 overflow-y-auto rounded-md bg-stone-50 px-3 py-2 font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap">
                {reviewed.description}
              </pre>
            ) : (
              <span className="text-stone-500">{t('tracker.issue.noDescription')}</span>
            )}
          </Row>
        </dl>
        {changed ? (
          <Notice
            tone="warning"
            title={t('tracker.disclosure.changedTitle')}
            actions={
              <Button size="sm" icon={<RotateCw />} onClick={review}>
                {t('tracker.issue.conflictReload')}
              </Button>
            }
          >
            {t('tracker.disclosure.changedBody')}
          </Notice>
        ) : mutation.error ? (
          <ActionError error={mutation.error} />
        ) : input === null ? (
          <Notice tone="error" title={t('tracker.disclosure.unverifiableTitle')}>
            {t('tracker.disclosure.unverifiableBody')}
          </Notice>
        ) : null}
      </div>
    </Dialog>
  )
}
