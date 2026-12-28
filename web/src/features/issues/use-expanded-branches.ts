// The epics tree's open branches, kept in `localStorage` per person and
// workspace: they survive a reload and a change of project scope.
import { useState } from 'react'
import { expandedStorageKey, parseExpanded, serializeExpanded, toggleBranch } from './epic-explorer'

/** Unavailable storage (private mode, blocked) starts collapsed. */
function load(storageKey: string): ReadonlySet<string> {
  try {
    return parseExpanded(localStorage.getItem(storageKey))
  } catch {
    return new Set()
  }
}

export function useExpandedBranches(workspaceId: string, sub: string) {
  const storageKey = expandedStorageKey(workspaceId, sub)
  const [state, setState] = useState(() => ({ storageKey, expanded: load(storageKey) }))
  // Another person signed in meanwhile: theirs, not the previous person's.
  const current = state.storageKey === storageKey ? state : { storageKey, expanded: load(storageKey) }
  if (current !== state) setState(current)

  const toggle = (branch: string) => {
    const expanded = toggleBranch(current.expanded, branch)
    setState({ storageKey, expanded })
    try {
      localStorage.setItem(storageKey, serializeExpanded(expanded))
    } catch {
      // Storage full or blocked: branches still open and close until the page reloads.
    }
  }
  return { expanded: current.expanded, toggle }
}
