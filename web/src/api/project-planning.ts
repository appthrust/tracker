import { infiniteQueryOptions, queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import { projectsQuery } from './queries'
import { trackerApi, type CreateDocumentInput, type ProjectDocument, type UpdateDocumentInput } from './tracker'

const projects = trackerApi.projects
export const timelineMarkersQuery = queryOptions({
  queryKey: ['tracker', 'project-timeline'] as const,
  queryFn: () => projects.timeline(),
})

export const documentsQuery = (projectId: string) => queryOptions({
  queryKey: ['tracker', 'documents', projectId] as const,
  queryFn: () => projects.documents(projectId),
})

export const documentQuery = (projectId: string, documentId: string) => queryOptions({
  queryKey: ['tracker', 'document', projectId, documentId] as const,
  queryFn: () => projects.document(projectId, documentId),
  refetchInterval: false,
})

export const documentHistoryQuery = (projectId: string, documentId: string) => infiniteQueryOptions({
  queryKey: ['tracker', 'document-history', projectId, documentId] as const,
  initialPageParam: null as number | null,
  queryFn: ({ pageParam }) => projects.revisions(projectId, documentId, pageParam),
  getNextPageParam: (last) => last.nextBefore ?? undefined,
  refetchInterval: false,
})

export const documentRevisionQuery = (projectId: string, documentId: string, revision: number) => queryOptions({
  queryKey: ['tracker', 'document-revision', projectId, documentId, revision] as const,
  queryFn: () => projects.revision(projectId, documentId, revision),
  staleTime: Infinity,
  refetchInterval: false,
})

export function useDocumentMutations(projectId: string) {
  const client = useQueryClient()
  const onSuccess = async (doc: ProjectDocument) => {
    const { queryKey } = documentQuery(projectId, doc.id)
    await client.cancelQueries({ queryKey })
    client.setQueryData(queryKey, doc)
    await Promise.all([
      client.invalidateQueries({ queryKey: documentsQuery(projectId).queryKey }),
      client.invalidateQueries({ queryKey: documentHistoryQuery(projectId, doc.id).queryKey }),
      client.invalidateQueries({ queryKey: projectsQuery.queryKey }),
    ])
  }
  return {
    create: useMutation({
      mutationFn: ({ input, key }: { input: CreateDocumentInput; key: string }) => projects.createDocument(projectId, input, key),
      onSuccess,
    }),
    update: useMutation({ mutationFn: ({ id, input }: { id: string; input: UpdateDocumentInput }) => projects.updateDocument(projectId, id, input), onSuccess }),
  }
}
