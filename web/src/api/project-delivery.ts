import { infiniteQueryOptions, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { timelineMarkersQuery } from './project-planning'
import { projectsQuery } from './queries'
import { trackerApi, type CreateMilestoneInput, type CreateProjectUpdate, type UpdateMilestoneInput } from './tracker'

export function projectUpdatesQuery(projectId: string) {
  return infiniteQueryOptions({
    queryKey: ['tracker', 'project-updates', projectId] as const,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => trackerApi.projects.updates(projectId, pageParam),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: false,
  })
}

export function usePostProjectUpdate(projectId: string) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateProjectUpdate) => trackerApi.projects.postUpdate(projectId, input),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: projectsQuery.queryKey }),
        client.invalidateQueries({ queryKey: projectUpdatesQuery(projectId).queryKey }),
      ])
    },
  })
}

export function milestonesQuery(projectId: string | null | undefined) {
  return queryOptions({
    queryKey: ['tracker', 'milestones', projectId] as const,
    queryFn: () => trackerApi.projects.milestones(projectId!),
    enabled: Boolean(projectId && projectId !== 'none'),
  })
}

export function useMilestoneMutations(projectId: string) {
  const client = useQueryClient()
  const onSuccess = () => Promise.all([
    client.invalidateQueries({ queryKey: milestonesQuery(projectId).queryKey }),
    client.invalidateQueries({ queryKey: timelineMarkersQuery.queryKey }),
  ])
  return {
    create: useMutation({ mutationFn: (input: CreateMilestoneInput) => trackerApi.projects.createMilestone(projectId, input), onSuccess }),
    update: useMutation({ mutationFn: ({ id, input }: { id: string; input: UpdateMilestoneInput }) => trackerApi.projects.updateMilestone(projectId, id, input), onSuccess }),
    remove: useMutation({ mutationFn: (id: string) => trackerApi.projects.removeMilestone(projectId, id), onSuccess }),
  }
}
