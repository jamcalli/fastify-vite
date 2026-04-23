import type { InferDataFromTag, QueryKey } from '@tanstack/query-core'
import type { FastifyRequest } from 'fastify'

export interface SsrQueryCacheEntry {
  queryKey: readonly unknown[]
  data: unknown
}

declare module 'fastify' {
  interface FastifyRequest {
    // Declared null by prepareServer's decorateRequest
    ssrQueryCache?: SsrQueryCacheEntry[] | null
  }
}

interface QueryClientLike {
  setQueryData(queryKey: readonly unknown[], data: unknown): unknown
}

// Seeds the SSR query cache from a *.server.ts preHandler; a queryOptions() key types data, as setQueryData does
export function primeQuery<TData = unknown, TQueryKey extends QueryKey = QueryKey>(
  request: FastifyRequest,
  options: { queryKey: TQueryKey },
  data: InferDataFromTag<TData, TQueryKey>,
): void {
  request.ssrQueryCache ??= []
  request.ssrQueryCache.push({ queryKey: options.queryKey, data })
}

// Drains the SSR query cache into the QueryClient
export function applyPrimedQueries(
  request: FastifyRequest | undefined,
  queryClient: QueryClientLike,
): void {
  for (const entry of request?.ssrQueryCache ?? []) {
    // Wrap in updater fn so function-valued data is stored, not invoked
    queryClient.setQueryData(entry.queryKey, () => entry.data)
  }
}
