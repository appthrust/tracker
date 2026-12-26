import { useState } from 'react'

/** Capture the opener at the open transition, before a child input's autoFocus can steal focus. */
export function useReturnFocus(open: boolean) {
  const [wasOpen, setWasOpen] = useState(false)
  const [opener, setOpener] = useState<HTMLElement | null>(null)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      const active = document.activeElement
      if (active instanceof HTMLElement) {
        // A menu item or a picker's search box disappears when it opens a dialog. Return to its trigger instead.
        const popup = active.closest('[role="menu"], [data-radix-popper-content-wrapper] [role="dialog"]')
        setOpener(popup?.id ? document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(popup.id)}"]`) ?? active : active)
      }
    }
  }
  return {
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault()
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    },
  }
}
