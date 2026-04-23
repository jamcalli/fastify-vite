import { createRouter } from '@tanstack/react-router'
import { trimPathRight } from '@tanstack/router-core'
import type { AnyRoute } from '@tanstack/router-core'
import { ROUTE_HOOKS } from './sibling.ts'
import type { SiblingDefinition, SiblingHooks, SiblingRouteOptions } from './sibling.ts'

// Route id of the catch-all the renderer adds when the tree has none
export const CATCH_ALL_ROUTE_ID = '__catch_all__'

const CATCH_ALL_PATHS = new Set(['/$', '/{$}', '*', '/*'])

export function isCatchAllPath(path: string) {
  return CATCH_ALL_PATHS.has(path)
}

interface ResolvedSibling {
  hooks?: SiblingHooks
  cascadeHooks: boolean
  overwriteHooks: boolean
  routeOptions?: SiblingRouteOptions
}

export interface ResolvedRoute {
  path: string
  name: string
  ancestorHooks: SiblingHooks[]
  ownHooks?: SiblingHooks
  routeOptions?: SiblingRouteOptions
}

// TanStack's Route type leaves children as `unknown`; narrowed at the visit boundary
interface AnyNode {
  id: string
  path?: string
  fullPath: string
  children?: unknown
}

interface AnyRouterLike {
  routeTree: AnyNode
  routesByPath: Record<string, AnyNode>
}

// Maps a `.server.{ext}` glob key to the matching TanStack route id
export function normalizeConfigKey(globKey: string, routesDir = 'routes'): string | null {
  let k = globKey.replace(/^(\.?\/)+/, '')
  const prefix = routesDir.replace(/^(\.?\/)+|\/+$/g, '') + '/'
  if (!k.startsWith(prefix)) return null
  k = k.slice(prefix.length)
  const stripped = k.replace(/\.server\.(tsx?|jsx?)$/, '')
  if (stripped === k) return null
  // TanStack's [.] escape means a literal dot, not the flat-route separator
  const segments = stripped
    .split('/')
    .flatMap((seg) => seg.split('[.]').join('\x00').split('.'))
    .map((seg) => seg.split('\x00').join('.'))
  // Root-level index.tsx has id '/'
  if (segments.length === 1 && segments[0] === 'index') return '/'
  // __root.tsx generates the sentinel route id `__root__`
  if (segments.length === 1 && segments[0] === '__root') return '__root__'
  // Nested index route ids keep a trailing slash, e.g. _app/index -> /_app/
  if (segments[segments.length - 1] === 'index') {
    segments.pop()
    return `/${segments.join('/')}/`
  }
  return '/' + segments.join('/')
}

export function buildRoutes(
  router: AnyRouterLike,
  rawSiblings: Record<string, unknown> = {},
  options: { routesDir?: string } = {},
): ResolvedRoute[] {
  const siblingsById = resolveSiblings(rawSiblings, options.routesDir)
  const consumedIds = new Set<string>()
  const emitted: ResolvedRoute[] = []
  const routesByPath = router.routesByPath
  let rootStack: SiblingHooks[] = []

  const visit = (node: AnyNode, ancestorStack: SiblingHooks[]) => {
    const sibling = siblingsById.get(node.id)
    // routesByPath keys are trailing-slash-trimmed and exclude pathless layouts
    const isEmitted = routesByPath[trimPathRight(node.fullPath)] === node

    if (sibling && !sibling.cascadeHooks && !isEmitted) {
      throw new Error(
        `Sibling for pathless/layout route "${node.id}" does not set cascadeHooks; its hooks can never fire. Set \`cascadeHooks: true\` in its \`defineSibling({ ... })\` or remove the file.`,
      )
    }

    if (sibling) consumedIds.add(node.id)

    // overwriteHooks starts a new cascade at this node, like @fastify/autoload's option
    const baseStack = sibling?.overwriteHooks ? [] : ancestorStack
    // Own sibling applies to this route's emission; cascadeHooks extends to descendants
    const descendantStack =
      sibling?.hooks && sibling.cascadeHooks ? [...baseStack, sibling.hooks] : baseStack

    if (node === router.routeTree) rootStack = descendantStack

    if (isEmitted) {
      emitted.push({
        path: node.fullPath,
        name: node.id,
        ancestorHooks: baseStack,
        ownHooks: sibling?.hooks,
        routeOptions: sibling?.routeOptions,
      })
    }

    for (const child of (node.children as readonly AnyNode[] | undefined) ?? []) {
      visit(child, descendantStack)
    }
  }
  visit(router.routeTree, [])

  // Unmatched URLs render TanStack's notFoundComponent instead of Fastify's 404
  if (!emitted.some((route) => isCatchAllPath(route.path))) {
    emitted.push({ path: '/*', name: CATCH_ALL_ROUTE_ID, ancestorHooks: rootStack })
  }

  // Dangling siblings: filename pointed at a route id that isn't in the tree
  for (const id of siblingsById.keys()) {
    if (!consumedIds.has(id)) {
      throw new Error(
        `Sibling for route id "${id}" did not resolve to any known route. Check the filename.`,
      )
    }
  }

  return emitted
}

/** Builds from the route tree alone, so preparation never runs the app's router factory. */
export function buildRoutesFromTree(
  routeTree: AnyRoute,
  rawSiblings: Record<string, unknown> = {},
  options: { routesDir?: string } = {},
): ResolvedRoute[] {
  const seeded = globalThis.__TSR_CACHE__ !== undefined
  const router = createRouter({ routeTree })
  // The server route-tree cache must come from the app's own router options (caseSensitive, routeMasks)
  if (!seeded) globalThis.__TSR_CACHE__ = undefined
  return buildRoutes(router, rawSiblings, options)
}

function resolveSiblings(
  rawSiblings: Record<string, unknown>,
  routesDir = 'routes',
): Map<string, ResolvedSibling> {
  const map = new Map<string, ResolvedSibling>()
  for (const [key, mod] of Object.entries(rawSiblings)) {
    const routeId = normalizeConfigKey(key, routesDir)
    if (!routeId) {
      throw new Error(`${key} is not a valid sibling path under "${routesDir}/"`)
    }
    map.set(routeId, extractSibling(mod, key))
  }
  return map
}

const SIBLING_KEYS = new Set<string>(['hooks', 'routeOptions', 'cascadeHooks', 'overwriteHooks'])

const RENDERER_ROUTE_OPTIONS = ['url', 'handler']

const HOOK_NAMES = new Set<string>(ROUTE_HOOKS)

// Upper-cased and de-duplicated, without HEAD since Fastify adds it for every GET route
export function pageMethods(method: unknown, owner: string): string[] {
  const methods = [method ?? 'GET'].flat()
  if (!methods.every((m): m is string => typeof m === 'string')) {
    throw new Error(`${owner} sets routeOptions.method to something other than method names`)
  }
  const upper = methods.map((m) => m.toUpperCase())
  if (!upper.includes('GET')) {
    throw new Error(`${owner} sets routeOptions.method without GET, but a page must serve GET`)
  }
  return [...new Set(upper.filter((m) => m !== 'HEAD'))]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function checkHooks(hooks: unknown, filename: string) {
  if (!isRecord(hooks)) {
    throw new Error(`${filename} option 'hooks' must be an object of lifecycle hooks`)
  }
  for (const [name, value] of Object.entries(hooks)) {
    if (!HOOK_NAMES.has(name)) {
      throw new Error(
        `${filename} sets unknown hook '${name}'; hooks takes ${ROUTE_HOOKS.join(', ')}`,
      )
    }
    if (![value].flat().every((hook) => typeof hook === 'function')) {
      throw new Error(`${filename} hook '${name}' must be a function or an array of functions`)
    }
  }
}

function extractSibling(mod: unknown, filename: string): ResolvedSibling {
  const definition = isRecord(mod) ? mod.default : undefined
  if (!isRecord(definition)) {
    throw new Error(`${filename} must export default defineSibling({ ... })`)
  }
  for (const key of Object.keys(definition)) {
    if (!SIBLING_KEYS.has(key)) throw new Error(`${filename} sets unknown sibling option '${key}'`)
  }
  const { hooks, routeOptions, cascadeHooks, overwriteHooks } = definition as SiblingDefinition
  if (hooks !== undefined) checkHooks(hooks, filename)
  if (routeOptions !== undefined && !isRecord(routeOptions)) {
    throw new Error(`${filename} option 'routeOptions' must be a plain object`)
  }
  for (const key of Object.keys(routeOptions ?? {})) {
    if (RENDERER_ROUTE_OPTIONS.includes(key)) {
      throw new Error(`${filename} sets routeOptions.${key}, which the renderer owns`)
    }
    if (HOOK_NAMES.has(key)) {
      throw new Error(
        `${filename} sets routeOptions.${key}; move the hook into the sibling's hooks`,
      )
    }
  }
  pageMethods(routeOptions?.method, filename)
  for (const [name, flag] of Object.entries({ cascadeHooks, overwriteHooks })) {
    if (flag !== undefined && typeof flag !== 'boolean') {
      throw new Error(`${filename} option '${name}' must be a boolean`)
    }
  }
  if (cascadeHooks && !hooks) {
    throw new Error(`${filename} sets cascadeHooks without hooks to cascade`)
  }
  return {
    hooks,
    cascadeHooks: cascadeHooks === true,
    overwriteHooks: overwriteHooks === true,
    routeOptions,
  }
}
