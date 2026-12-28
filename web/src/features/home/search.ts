import { isIdentifier } from '../../model/issues'
import { listHref, paths } from '../../routes/paths'

/**
 * Where a search from the home page leads. The server's text filter reads
 * titles and descriptions only, so an identifier with this workspace's key
 * opens the issue itself; other look-alikes ("UTF-8") stay words. Words open
 * the list in the current project scope, and nothing typed the whole list.
 */
export function searchHref(input: string, workspaceKey: string, scope: string | null): string {
  const q = input.trim()
  const identifier = q.toUpperCase()
  if (isIdentifier(identifier) && identifier.startsWith(`${workspaceKey.toUpperCase()}-`)) return paths.issue(identifier)
  return listHref(paths.issues, { filter: { q }, project: scope })
}
