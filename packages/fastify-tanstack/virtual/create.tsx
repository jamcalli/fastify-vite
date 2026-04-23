import { installPreloadRecovery } from '@fastify/tanstack/client'
import { createRouter } from '@tanstack/react-router'
import { routeTree } from '$app/routes.ts'

export function createAppRouter() {
  installPreloadRecovery()
  return createRouter({
    routeTree,
  })
}
