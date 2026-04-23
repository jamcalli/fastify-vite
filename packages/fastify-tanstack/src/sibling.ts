import type {
  HTTPMethods,
  RawReplyDefaultExpression,
  RawRequestDefaultExpression,
  RawServerDefault,
  RouteGenericInterface,
  RouteOptions,
} from 'fastify'

export type RenderMode = 'stream' | 'full' | 'buffered'

// Render flags ride route config because request.routeOptions hides custom keys
declare module 'fastify' {
  interface FastifyContextConfig {
    // routeId is the TanStack route id the Fastify route stands for
    tanstack?: { render?: RenderMode; routeId?: string }
  }
}

// The request lifecycle hooks Fastify accepts as route options
export const ROUTE_HOOKS = [
  'onRequest',
  'preParsing',
  'preValidation',
  'preHandler',
  'preSerialization',
  'onSend',
  'onResponse',
  'onError',
  'onTimeout',
  'onRequestAbort',
] as const

export type RouteHookName = (typeof ROUTE_HOOKS)[number]

type PageRouteOptions<RouteGeneric extends RouteGenericInterface> = RouteOptions<
  RawServerDefault,
  RawRequestDefaultExpression,
  RawReplyDefaultExpression,
  RouteGeneric
>

// Each value is one handler or an array, typed as Fastify types the matching route option
export type SiblingHooks<RouteGeneric extends RouteGenericInterface = RouteGenericInterface> = Pick<
  PageRouteOptions<RouteGeneric>,
  RouteHookName
>

// A page always serves GET, so a method list must start with it
export type PageMethod = 'GET' | readonly ['GET', ...HTTPMethods[]]

// The renderer owns url and handler, and hooks go in the sibling's hooks
export type SiblingRouteOptions<
  RouteGeneric extends RouteGenericInterface = RouteGenericInterface,
> = Omit<Partial<PageRouteOptions<RouteGeneric>>, 'url' | 'method' | 'handler' | RouteHookName> & {
  // 'stream' (default) matches TanStack's defaultStreamHandler; 'full' waits for the
  // whole tree; 'buffered' also swaps script-src nonces for hashes so shared caches can hold it
  render?: RenderMode
  // Add methods after GET, such as POST for a form that posts back to itself
  method?: PageMethod
}

export interface SiblingDefinition<
  RouteGeneric extends RouteGenericInterface = RouteGenericInterface,
> {
  hooks?: SiblingHooks<RouteGeneric>
  routeOptions?: SiblingRouteOptions<RouteGeneric>
  // Also applies these hooks to every descendant route; required on pathless layouts
  cascadeHooks?: boolean
  // Drops the hooks inherited from ancestors for this route and its subtree
  overwriteHooks?: boolean
}

// The default export of a `.server.ts` sibling; glob-loaded modules are otherwise never type-checked
export function defineSibling<RouteGeneric extends RouteGenericInterface = RouteGenericInterface>(
  definition: SiblingDefinition<RouteGeneric>,
): SiblingDefinition<RouteGeneric> {
  return definition
}
