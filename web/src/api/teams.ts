import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { trackerApi, type Team, type UpdateTeamInput } from './tracker'

export const teamsQuery = queryOptions({ queryKey: ['tracker', 'teams'] as const, queryFn: () => trackerApi.teams.list() })
export const teamMembersQuery = (id: string) =>
  queryOptions({ queryKey: ['tracker', 'team-members', id] as const, queryFn: () => trackerApi.teams.members(id) })

export function useTeamMutations() {
  const client = useQueryClient()
  const onSuccess = (team: Team) => {
    client.setQueryData(teamsQuery.queryKey, (teams) => {
      if (!teams) return undefined
      return [...teams.filter((item) => item.id !== team.id), team].sort((a, b) => a.name.localeCompare(b.name))
    })
    void client.invalidateQueries({ queryKey: teamsQuery.queryKey })
    void client.invalidateQueries({ queryKey: teamMembersQuery(team.id).queryKey })
  }
  return {
    create: useMutation({ mutationFn: trackerApi.teams.create, onSuccess }),
    update: useMutation({ mutationFn: ({ id, input }: { id: string; input: UpdateTeamInput }) => trackerApi.teams.update(id, input), onSuccess }),
    membership: useMutation({ mutationFn: ({ id, joined }: { id: string; joined: boolean }) => trackerApi.teams.membership(id, joined), onSuccess }),
  }
}
