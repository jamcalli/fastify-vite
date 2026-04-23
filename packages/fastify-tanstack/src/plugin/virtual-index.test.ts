import type { ClientEntries } from '@fastify/vite'
import { createRootRoute, createRoute } from '@tanstack/react-router'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { prepareClient } from '../routing.ts'

const createAppRouter = vi.fn((req?: FastifyRequest) => {
  if (!req) throw new Error('createAppRouter called without a request')
  return {}
})

vi.mock('$app/create.tsx', () => ({ createAppRouter }))

vi.mock('$app/routes.ts', () => {
  const rootRoute = createRootRoute()
  const cards = createRoute({ getParentRoute: () => rootRoute, path: '/cards/$id' })
  const index = createRoute({ getParentRoute: () => rootRoute, path: '/' })
  return { routeTree: rootRoute.addChildren([index, cards]) }
})

describe('virtual $app/index.ts', () => {
  it('prepares routes without calling createAppRouter', async () => {
    const entry = await import('../../virtual/index.ts')
    const client = await prepareClient(
      { ssr: entry } as unknown as ClientEntries,
      {} as FastifyInstance,
      undefined,
    )
    expect(client?.routes?.map((r) => r.path)).toEqual(['/', '/cards/$id', '/*'])
    expect(createAppRouter).not.toHaveBeenCalled()
  })
})
