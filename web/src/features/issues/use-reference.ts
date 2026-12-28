import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { createContext, createElement, useContext, useMemo, type ReactNode } from 'react'
import { agentsQuery, labelsQuery, meQuery, projectsQuery, statusesQuery, viewsQuery, workspaceQuery } from '../../api/queries'
import { teamsQuery } from '../../api/teams'
import type { Agent, Label, Me, Project, Status, Team, View, Workspace } from '../../api/tracker'
import { orderStatuses } from '../../model/issues'

const NO_PROJECTS: Project[] = []
const NO_AGENTS: Agent[] = []
const NO_TEAMS: Team[] = []

/**
 * The caller, workspace, statuses (category order), labels, views,
 * projects and agents. The root route loads them before any page renders, so
 * this never suspends there; the live queries keep pages current after writes
 * and every 15 s. Projects and agents are optional reference data (the root
 * only prefetches them): until they load, or if they fail, every screen works
 * as if there were none. `projects` includes archived ones (names for issues
 * that keep them); `activeProjects` is what pickers and the sidebar offer.
 * Likewise `agents` includes disabled ones and `activeAgents` is what the
 * assignee picker and mentions offer.
 */
function useReferenceData() {
  const { data: me } = useSuspenseQuery(meQuery)
  const { data: workspace } = useSuspenseQuery(workspaceQuery)
  const { data: rawStatuses } = useSuspenseQuery(statusesQuery)
  const { data: labels } = useSuspenseQuery(labelsQuery)
  const { data: views } = useSuspenseQuery(viewsQuery)
  const { data: projects = NO_PROJECTS } = useQuery(projectsQuery)
  const { data: teams = NO_TEAMS } = useQuery(teamsQuery)
  const { data: agents = NO_AGENTS } = useQuery(agentsQuery)
  return useMemo(() => {
    const statuses = orderStatuses(rawStatuses)
    const statusById = new Map<string, Status>(statuses.map((status) => [status.id, status]))
    const labelById = new Map<string, Label>(labels.map((label) => [label.id, label]))
    const sortedProjects = [...projects].sort((a, b) => a.name.localeCompare(b.name))
    const activeProjects = sortedProjects.filter((project) => !project.archived)
    const projectById = new Map<string, Project>(sortedProjects.map((project) => [project.id, project]))
    const sortedAgents = [...agents].sort((a, b) => a.name.localeCompare(b.name))
    const activeAgents = sortedAgents.filter((agent) => !agent.disabled)
    const teamById = new Map(teams.map((team) => [team.id, team]))
    const activeTeams = teams.filter((team) => !team.archived)
    return { me, workspace, statuses, labels, views, statusById, labelById, projects: sortedProjects, activeProjects, projectById, agents: sortedAgents, activeAgents, teams, teamById, activeTeams }
  }, [me, workspace, rawStatuses, labels, views, projects, agents, teams])
}

// One set of query observers and lookup tables for the entire issue surface,
// independent of how many rows and inline editors are mounted.
interface ReferenceData {
  me: Me
  workspace: Workspace
  statuses: Status[]
  statusById: Map<string, Status>
  labels: Label[]
  labelById: Map<string, Label>
  views: View[]
  projects: Project[]
  activeProjects: Project[]
  projectById: Map<string, Project>
  teams: Team[]
  activeTeams: Team[]
  teamById: Map<string, Team>
  agents: Agent[]
  activeAgents: Agent[]
}

const ReferenceContext = createContext<ReferenceData | null>(null)

export function ReferenceProvider({ children }: { children: ReactNode }) {
  return createElement(ReferenceContext.Provider, { value: useReferenceData() }, children)
}

export function useReference() {
  const data = useContext(ReferenceContext)
  if (!data) throw new Error('Missing Tracker reference provider')
  return data
}
