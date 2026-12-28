import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { IssueSummary } from '../../api/tracker'
import { cn } from '../../ui'

type Watch = (element: HTMLElement, report: (entry: IntersectionObserverEntry) => void) => () => void
const Viewport = createContext<Watch | null>(null)

/** One observer for the list or board, including the board's independently scrolling columns. */
export function IssueViewport({ children }: { children: ReactNode }) {
  const [watch] = useState((): Watch | null => {
    if (typeof IntersectionObserver === 'undefined') return null
    const listeners = new WeakMap<Element, (entry: IntersectionObserverEntry) => void>()
    const options = { rootMargin: '160px', scrollMargin: '160px' }
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) listeners.get(entry.target)?.(entry)
    }, options)
    return (element, report) => {
      listeners.set(element, report)
      observer.observe(element)
      return () => {
        observer.unobserve(element)
        listeners.delete(element)
      }
    }
  })
  return <Viewport.Provider value={watch}>{children}</Viewport.Provider>
}

/** Keep a cheap list item of the last measured height, not a tree of pickers. A keyboard jump can focus this slot before the observer fires. */
export function IssueSlot({ issue, card, index, count, children }: { issue: IssueSummary; card?: boolean; index: number; count: number; children: ReactNode }) {
  const watch = useContext(Viewport)
  const ref = useRef<HTMLLIElement>(null)
  const [height, setHeight] = useState(watch ? (card ? 144 : 40) : 0)
  const [focused, setFocused] = useState(false)
  const [dragging, setDragging] = useState(false)
  const mounted = !height || focused || dragging
  useLayoutEffect(() => watch?.(ref.current!, (entry) => {
    // Don't tear down an open property picker or expanded sprint story mid-interaction.
    if (!entry.isIntersecting && entry.target.querySelector('[aria-expanded="true"]')) return
    setHeight(entry.isIntersecting ? 0 : entry.boundingClientRect.height)
  }), [watch])
  useLayoutEffect(() => {
    const slot = ref.current
    if (mounted && slot && document.activeElement === slot) {
      const row = slot.querySelector<HTMLElement>('[data-issue-row]')
      row?.focus({ preventScroll: true })
      row?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
  }, [mounted, focused])
  return (
    <li
      ref={ref}
      data-issue-slot={issue.id}
      aria-label={mounted ? undefined : `${issue.identifier} ${issue.title}`}
      aria-setsize={Math.max(count, index + 1)}
      aria-posinset={index + 1}
      tabIndex={mounted ? -1 : 0}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onDragStart={() => setDragging(true)}
      onDragEnd={() => setDragging(false)}
      className={cn('shrink-0 scroll-mt-12', dragging && 'opacity-50')}
      style={mounted ? undefined : { height }}
    >
      {mounted ? children : null}
    </li>
  )
}

export function focusIssueRow(id: string) {
  const slot = document.querySelector<HTMLElement>(`[data-issue-slot="${CSS.escape(id)}"]`)
  const target = slot?.querySelector<HTMLElement>('[data-issue-row]') ?? slot
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
