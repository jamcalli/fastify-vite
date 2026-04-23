import type { FastifyInstance } from 'fastify'
import type { RuntimeConfig } from '@fastify/vite'
import {
  prepareClient,
  prepareServer,
  createRouteHandler,
  createErrorHandler,
  createRoute,
} from './routing.ts'
import type { TanStackClient } from './routing.ts'
import { createRenderFunction, createHtmlFunction } from './rendering.ts'
import type { RendererOptions } from './rendering.ts'

export {
  prepareClient,
  prepareServer,
  createRouteHandler,
  createErrorHandler,
  createRoute,
  createRenderFunction,
  createHtmlFunction,
}
export {
  applyRecoveredErrorPolicy,
  DEFAULT_MAX_PRELOAD_LINKS,
  DEFAULT_RENDER_TIMEOUT,
  RenderTimeoutError,
} from './rendering.ts'
export type { PageCache, RenderedPage, RendererOptions, RenderPage } from './rendering.ts'

export { buildRoutes, buildRoutesFromTree, normalizeConfigKey } from './build-routes.ts'
export type { ResolvedRoute } from './build-routes.ts'

export const clientModule = '$app/index.ts'

// Pass the result as @fastify/vite's `renderer`; the module namespace works too and uses the defaults
export function createRenderer(options: RendererOptions = {}) {
  return {
    clientModule,
    prepareClient,
    prepareServer,
    createRouteHandler,
    createErrorHandler,
    createRoute,
    createRenderFunction: (client: TanStackClient, scope: FastifyInstance, config: RuntimeConfig) =>
      createRenderFunction(client, scope, config, options),
    createHtmlFunction: (source: string, scope: FastifyInstance, config: RuntimeConfig) =>
      createHtmlFunction(source, scope, config, options),
  }
}
