import { readFileSync, existsSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteOptions } from 'fastify'
import type { AnyRouter } from '@tanstack/router-core'
import type {
  ClientEntries,
  ClientModule,
  CreateRouteArgs,
  RouteDefinition,
  RuntimeConfig,
} from '@fastify/vite'
import { buildDevManifest } from './dev-manifest.ts'
import { applyCollectedCspHashes, applyRecoveredErrorPolicy } from './rendering.ts'
import { CATCH_ALL_ROUTE_ID, isCatchAllPath, pageMethods } from './build-routes.ts'
import { ROUTE_HOOKS } from './sibling.ts'
import type { RouteHookName, SiblingHooks, SiblingRouteOptions } from './sibling.ts'
import { pathShape, translateRoutePath, withTrailingSlashForms } from './translate-path.ts'

interface TanStackRoute extends RouteDefinition {
  path: string
  name?: string
  urls?: string[]
  ancestorHooks?: SiblingHooks[]
  ownHooks?: SiblingHooks
  routeOptions?: SiblingRouteOptions
}

// Declares the request decorations; primeQuery and the render fill them lazily
export function prepareServer(scope: FastifyInstance) {
  scope.decorateRequest('ssrQueryCache', null)
  scope.decorateRequest('ssrRenderError', null)
  scope.decorateRequest('ssrCspHashes', null)
}

// Route-level onSend runs after every app hook, so no app CSP or cache policy set late can undo these
async function enforcePageHeaders(request: FastifyRequest, reply: FastifyReply, payload: unknown) {
  applyCollectedCspHashes(reply)
  if (request.ssrRenderError != null) applyRecoveredErrorPolicy(reply)
  return payload
}

export type CreateAppRouter = (req?: FastifyRequest) => AnyRouter
export type GetRoutes = () => TanStackRoute[] | Promise<TanStackRoute[]>

export interface TanStackClient extends ClientModule {
  createAppRouter: CreateAppRouter
  getRoutes?: GetRoutes
  routes?: TanStackRoute[]
  _manifest?: import('@tanstack/router-core').ServerManifest
}

// HMR re-imports produce a new createAppRouter identity; unchanged modules hit the cache
const preparedCache = new WeakMap<CreateAppRouter, TanStackClient>()

export async function prepareClient(
  entries: ClientEntries,
  scope: FastifyInstance,
  config?: RuntimeConfig,
) {
  const source = entries.ssr as TanStackClient | undefined
  if (!source) return null

  if (config?.dev && typeof source.createAppRouter === 'function') {
    const cached = preparedCache.get(source.createAppRouter)
    if (cached) return cached
  }

  // ESM module namespaces are frozen; spread so we can mutate
  const client: TanStackClient = { ...source }

  if (config?.dev) {
    const devServer = scope.vite.devServer
    if (devServer) {
      client._manifest = await buildDevManifest(devServer)
    }
  } else if (config) {
    client._manifest = loadManifest(config)
  }

  if (typeof client.createAppRouter !== 'function') {
    throw new Error('createAppRouter must be a function exported from $app/index.ts')
  }
  if (client.getRoutes !== undefined && typeof client.getRoutes !== 'function') {
    throw new Error('getRoutes must be a function (or omitted) on $app/index.ts')
  }

  let prepared: TanStackClient = client
  if (typeof client.getRoutes === 'function') {
    const routes = [...(await client.getRoutes())]
    // Without a catch-all, unmatched URLs hit Fastify's 404 instead of TanStack's notFoundComponent
    if (!routes.some((r) => isCatchAllPath(r.path))) {
      routes.push({ path: '/*', name: CATCH_ALL_ROUTE_ID })
    }
    assignRouteUrls(routes)
    prepared = { ...client, routes }
  }

  if (config?.dev && typeof source.createAppRouter === 'function') {
    preparedCache.set(source.createAppRouter, prepared)
  }
  return prepared
}

// A route's own full-param registration beats another route's optional-dropped variant
function assignRouteUrls(routes: TanStackRoute[]) {
  const translated = routes.map((route) => translateRoutePath(route.path).paths)
  const canonical = new Set(translated.map((paths) => pathShape(paths[0] as string)))
  const claimed = new Set<string>()
  routes.forEach((route, i) => {
    const [own, ...variants] = translated[i] as string[]
    const urls = [own as string]
    for (const variant of variants) {
      const shape = pathShape(variant)
      if (canonical.has(shape) || claimed.has(shape)) continue
      claimed.add(shape)
      urls.push(variant)
    }
    route.urls = urls
  })
}

function loadManifest(
  config: RuntimeConfig,
): import('@tanstack/router-core').ServerManifest | undefined {
  const ssrOutDir = resolveSsrOutDir(config)
  if (!ssrOutDir) return undefined
  const manifestPath = join(ssrOutDir, 'manifest.json')
  if (!existsSync(manifestPath)) {
    // Without it <Scripts /> renders nothing and pages never hydrate
    throw new Error(
      `Route manifest not found at ${manifestPath}. The ssr build did not emit manifest.json; check outDirs.ssr and that the @fastify/tanstack vite plugin ran for the ssr environment.`,
    )
  }
  try {
    return JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    throw new Error(
      `Failed to read or parse route manifest at ${manifestPath}: ${(err as Error).message}`,
    )
  }
}

function resolveSsrOutDir(config: RuntimeConfig): string | null {
  const fastifyConfig = (config.viteConfig as { fastify?: { outDirs?: Record<string, string> } })
    .fastify
  const ssrOutDir = fastifyConfig?.outDirs?.ssr
  if (ssrOutDir) {
    return isAbsolute(ssrOutDir) ? ssrOutDir : join(config.root, ssrOutDir)
  }
  let distDir = config.viteConfig.build.outDir
  if (!isAbsolute(distDir)) distDir = join(config.viteConfig.root, distDir)
  return join(distDir, '..', 'server')
}

export function createRouteHandler() {
  return (_: FastifyRequest, reply: FastifyReply) => reply.html()
}

export function createErrorHandler(_: unknown, scope: FastifyInstance, config: RuntimeConfig) {
  return async (error: Error, req: FastifyRequest, reply: FastifyReply) => {
    req.log.error(error)
    if (config.dev) {
      scope.vite.devServer?.ssrFixStacktrace(error)
      // Lazy so static-import bundlers don't pull youch's CJS into SSR output
      const { default: Youch } = await import('youch')
      const youch = new Youch(error, req.raw)
      reply.code(500)
      reply.type('text/html')
      reply.send(await youch.toHTML())
      return reply
    }
    return scope.errorHandler(error, req, reply)
  }
}

// Concatenates per hook name in layer order; a layer value may be one hook or an array
function mergeRouteHooks(layers: SiblingHooks[]) {
  const merged: Partial<Record<RouteHookName, unknown[]>> = {}
  for (const name of ROUTE_HOOKS) {
    const hooks = layers.flatMap((layer): unknown[] => [layer[name] ?? []].flat())
    if (hooks.length > 0) merged[name] = hooks
  }
  return merged
}

// find-my-way already folds both forms together here and would reject the second as a duplicate
function ignoresTrailingSlash(scope: FastifyInstance) {
  const { routerOptions, ignoreTrailingSlash } = scope.initialConfig
  return routerOptions?.ignoreTrailingSlash === true || ignoreTrailingSlash === true
}

export async function createRoute(
  { handler, errorHandler, route }: CreateRouteArgs,
  scope: FastifyInstance,
  _config: RuntimeConfig,
) {
  if (!route?.path || !handler) return

  const { urls, name, ancestorHooks = [], ownHooks, routeOptions } = route as TanStackRoute
  const paths = urls ?? translateRoutePath(route.path).paths
  const routePaths = ignoresTrailingSlash(scope) ? paths : withTrailingSlashForms(paths)

  // request.routeOptions only exposes a fixed property set; custom flags must ride config
  const { render, method, ...fastifyOptions }: SiblingRouteOptions = routeOptions ?? {}
  const methods = pageMethods(method, `Route ${route.path}`)
  // Ancestors outermost first, then the route's own, then the renderer's onSend last
  const hooks = mergeRouteHooks([...ancestorHooks, ownHooks ?? {}, { onSend: enforcePageHeaders }])
  for (const url of routePaths) {
    // Spread first so user opts can't clobber renderer wiring
    scope.route({
      ...fastifyOptions,
      ...hooks,
      url,
      method: methods,
      config: { ...fastifyOptions.config, tanstack: { render, routeId: name } },
      errorHandler: fastifyOptions.errorHandler ?? errorHandler,
      handler,
    } as RouteOptions)
  }
}
