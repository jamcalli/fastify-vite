import { randomBytes } from 'node:crypto'
import { PassThrough } from 'node:stream'
import { createElement } from 'react'
import { createRequire } from 'node:module'

// Bun's react-dom/server shim only activates through require(), not ESM import.
// Without this, renderToPipeableStream silently uses the wrong implementation.
const _require = createRequire(import.meta.url)
const reactDomServer = _require('react-dom/server.node') as typeof import('react-dom/server')
import { createServerHistory } from '@tanstack/history'
import { RouterProvider } from '@tanstack/react-router'
import {
  DEV_STYLES_ATTR,
  _getRenderedMatches,
  getScriptPreloadAttrs,
  resolveManifestCssLink,
} from '@tanstack/router-core'
import type { AnyRedirect, AnyRoute, AnyRouter, ManifestRouteAssets } from '@tanstack/router-core'
import { isbot } from 'isbot'
import {
  attachRouterServerSsrUtils,
  getNormalizedURL,
  getSsrStatus,
  transformPipeableStreamWithRouter,
} from '@tanstack/router-core/ssr/server'
import { mergeHeaders } from '@tanstack/router-core/ssr/client'
import { text } from 'node:stream/consumers'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type {
  HtmlFunction,
  RenderFunction,
  RenderResult as ViteRenderResult,
  RuntimeConfig,
} from '@fastify/vite'
import { CATCH_ALL_ROUTE_ID } from './build-routes.ts'
import type { RenderMode } from './sibling.ts'
import { hashNoncedInlineContent, rewriteCspHashes } from './csp.ts'
import { buildDevStylesHref } from './dev-manifest.ts'
import type { TanStackClient } from './routing.ts'

declare module 'fastify' {
  interface FastifyRequest {
    // First error React recovered from with a client-render fallback; null when SSR was clean
    ssrRenderError?: unknown
    // Inline script and style hashes of a buffered render; null until one finishes
    ssrCspHashes?: { scripts: string[]; styles: string[] } | null
  }
}

export const DEFAULT_RENDER_TIMEOUT = 10_000
export const DEFAULT_MAX_PRELOAD_LINKS = 20

// What a render answers with before its body is known
interface PageHead {
  status: number
  // Only what the render produced; a redirect is the presence of location
  headers: Record<string, string | string[]>
  // Kept apart from headers because these merge with a Link header already on the reply
  preloadLinks: string[]
}

// A finished buffered page as plain JSON-safe data, sendable for any request it was rendered for
export interface RenderedPage extends PageHead {
  html: string
  cspHashes: { scripts: string[]; styles: string[] }
  // React fell back to client rendering somewhere, so no cache may keep the page
  recoveredError: boolean
  // A plain 200 with no recovered error, redirect or cookie
  cacheable: boolean
}

// Renders the page, at another path and search than request.url when one is given
export type RenderPage = (url?: string) => Promise<RenderedPage>

export type PageCache = (request: FastifyRequest, render: RenderPage) => Promise<RenderedPage>

export interface RendererOptions {
  // Milliseconds from request start until the response body is handed off; 0 disables
  timeout?: number
  // The nonce in this request's CSP header, used for stream and full renders
  nonce?: (request: FastifyRequest) => string | undefined
  // Cap on Link preload header entries; 0 disables
  maxPreloadLinks?: number
  // Answers buffered GETs; joined callers share one result, so its key must cover everything that changes the output
  pageCache?: PageCache
}

export class RenderTimeoutError extends Error {
  readonly statusCode = 504
  readonly code = 'FST_TANSTACK_RENDER_TIMEOUT'
  constructor(timeout: number) {
    super(`SSR render did not finish within ${timeout}ms`)
    this.name = 'RenderTimeoutError'
  }
}

class ClientDisconnectError extends Error {
  constructor() {
    super('Client disconnected during SSR render')
    this.name = 'ClientDisconnectError'
  }
}

interface RenderedBody {
  reactOut: PassThrough
  abort: (reason?: unknown) => void
}

interface RenderOverrides extends NonNullable<Parameters<RenderFunction>[0]> {
  url?: string
  // Other requests may wait on this render, so its own client leaving must not abort it
  shared?: boolean
}

interface RenderResult extends ViteRenderResult {
  // Absent for redirects and HEAD requests
  body?: RenderedBody
  router: AnyRouter
  redirect?: AnyRedirect
  // Canonical same-origin location answered before any load
  earlyRedirect?: { href: string; status: number }
  signal: AbortSignal
  // Set only for buffered renders; the nonce never leaves the server
  bufferedNonce?: string
  // Whether this render recovered from an error; request.ssrRenderError may hold an earlier one
  recovered: { error: boolean }
  // Stops the render timeout once the body is handed off
  settle: () => void
}

export async function createRenderFunction(
  client: TanStackClient,
  _scope: FastifyInstance,
  config: RuntimeConfig,
  options: RendererOptions = {},
): Promise<RenderFunction> {
  const { createAppRouter } = client
  const baseManifest = client._manifest
  const isDev = !!config?.dev
  const timeout = options.timeout ?? DEFAULT_RENDER_TIMEOUT
  // Registered as reply.render()
  return async function (
    this: FastifyReply,
    { url: pageUrl, shared = false }: RenderOverrides = {},
  ): Promise<RenderResult> {
    const request = this.request
    const recovered = { error: false }
    const mode = resolveRenderMode(request)
    const router = createAppRouter(request)
    guardDeferredLoaders(router)
    // Wired before any await, so a disconnect or hang during loaders still aborts them
    const controller = new AbortController()
    const { signal } = controller
    // Both Node and Bun emit close on the ServerResponse when the client drops; a finished response makes this a no-op
    if (!shared) {
      this.raw.once('close', () => {
        if (!this.raw.writableEnded) controller.abort(new ClientDisconnectError())
      })
    }
    const timer =
      timeout > 0
        ? setTimeout(() => controller.abort(new RenderTimeoutError(timeout)), timeout)
        : undefined
    const settle = () => clearTimeout(timer)
    try {
      // A fixed origin keeps a leading // in the path instead of parsing it as a host
      const { url, handledProtocolRelativeURL } = getNormalizedURL(
        `http://localhost${pageUrl ?? request.url}`,
      )
      const href = url.href.replace(url.origin, '')
      if (handledProtocolRelativeURL) {
        settle()
        return { router, earlyRedirect: { href, status: 308 }, signal, recovered, settle }
      }
      // Buffered output is cacheable, so it renders with a private nonce that only selects what to hash
      const bufferedNonce = mode === 'buffered' ? randomBytes(16).toString('base64') : undefined
      const nonce = bufferedNonce ?? options.nonce?.(request)
      // Hydration scripts read the nonce when SSR utils attach
      if (nonce !== undefined) router.update({ ssr: { ...router.options.ssr, nonce } })
      attachRouterServerSsrUtils({
        router,
        manifest: baseManifest,
        // Per-request dev-styles link so first paint has matched-route CSS
        getRequestAssets: isDev ? () => devStylesAssets(router) : undefined,
      })

      const history = createServerHistory(href)
      const origin = `${request.protocol}://${request.host}`
      router.update({ history, origin: router.options.origin ?? origin })

      // Checked before load so the loaders of a route Fastify did not pick never run
      const canonicalHref = resolveRouteMismatch(router, request)
      if (canonicalHref !== undefined) {
        settle()
        return {
          router,
          earlyRedirect: { href: canonicalHref, status: 307 },
          signal,
          recovered,
          settle,
        }
      }

      // Same internal load options router-core's createRequestHandler passes
      await router.load({ _signal: signal, _skipLocationUpdate: true })
      signal.throwIfAborted()

      const serverResult = router._serverResult
      if (serverResult?.type === 'redirect') {
        settle()
        return { router, redirect: serverResult.redirect, signal, recovered, settle }
      }

      // Fastify's auto HEAD routes reuse this handler; status and headers need no render
      if (request.method === 'HEAD') {
        settle()
        return { router, signal, recovered, settle }
      }

      await router.serverSsr?.dehydrate({ signal })
      signal.throwIfAborted()

      const app = createElement(RouterProvider, { router })

      const reactOut = new PassThrough()
      // Bots get the full tree so crawlers don't index the shell-only HTML
      const streaming = mode === 'stream' && !isbot(request.headers['user-agent'])
      const renderNonce = router.options.ssr?.nonce

      let abortRender = (_reason?: unknown) => {}
      // Captured for onError; method shorthand rebinds `this`
      const log = this.log
      await new Promise<void>((resolve, reject) => {
        try {
          // React 19 fires onAllReady twice when a boundary completes while its fallback is still pending
          let piped = false
          const pipeOnce = () => {
            if (piped || reactOut.destroyed) return resolve()
            piped = true
            stream.pipe(reactOut)
            resolve()
          }
          const stream = reactDomServer.renderToPipeableStream(app, {
            nonce:
              renderNonce === undefined ? undefined : { script: renderNonce, style: renderNonce },
            // Mirror upstream; progressive flushing can split the script-barrier marker the transform scans for
            progressiveChunkSize: Number.POSITIVE_INFINITY,
            ...(streaming ? { onShellReady: pipeOnce } : { onAllReady: pipeOnce }),
            onShellError: reject,
            // Also fires for errors React recovers from with Suspense fallbacks
            onError(error: unknown) {
              // Our own abort is not an error worth logging
              if (reactOut.destroyed || signal.aborted) return
              recovered.error = true
              request.ssrRenderError ??= error
              log.error(error, 'SSR render error')
            },
          })
          // Destroy before aborting so nothing pumps into a closed controller and onError sees destroyed
          abortRender = (reason?: unknown) => {
            if (reactOut.destroyed) return
            reactOut.destroy()
            try {
              stream.abort(reason)
            } catch {}
            resolve()
          }
          if (signal.aborted) abortRender(signal.reason)
          else signal.addEventListener('abort', () => abortRender(signal.reason), { once: true })
        } catch (error) {
          reject(error)
        }
      })
      signal.throwIfAborted()

      return {
        body: { reactOut, abort: abortRender },
        router,
        signal,
        bufferedNonce,
        recovered,
        settle,
      }
    } catch (err) {
      settle()
      router.serverSsr?.cleanup()
      throw err
    }
  }
}

// The return value of this function gets registered as reply.html()
export async function createHtmlFunction(
  _source: string,
  _scope: FastifyInstance,
  config: RuntimeConfig,
  options: RendererOptions = {},
): Promise<HtmlFunction> {
  // The dev manifest lists no route chunks, so dev sends no early hints at all
  const maxPreloadLinks = config?.dev ? 0 : (options.maxPreloadLinks ?? DEFAULT_MAX_PRELOAD_LINKS)
  // Root owns the document via shellComponent; stream React output directly
  return async function (this: FastifyReply) {
    const { routeOptions, headers } = this.request
    // API clients reaching the catch-all get the app's own 404 instead of an HTML page
    if (
      routeOptions.config?.tanstack?.routeId === CATCH_ALL_ROUTE_ID &&
      !acceptsHtml(headers.accept)
    ) {
      this.callNotFound()
      return this
    }
    const { pageCache } = options
    if (
      pageCache &&
      this.request.method === 'GET' &&
      resolveRenderMode(this.request) === 'buffered'
    ) {
      const page = await pageCache(this.request, async (url) => {
        const overrides: RenderOverrides = { url, shared: true }
        const result = (await this.render(overrides)) as unknown as RenderResult
        return finishPage(describePage(result, maxPreloadLinks), result)
      })
      // The client is gone, so there is nobody to answer
      if (this.raw.destroyed) return this
      applyPageHead(this, page)
      sendPage(this, page)
      return this
    }

    try {
      const result = (await this.render()) as unknown as RenderResult
      const head = describePage(result, maxPreloadLinks)
      // Set before the body finishes, so a response to a body failure still carries these headers
      applyPageHead(this, head)
      if (result.body && result.bufferedNonce === undefined) {
        const transformed = transformBody(result.router, result.body, result.signal)
        result.settle()
        // Errors before the shell are known now; later ones arrive after headers and cannot change them
        if (this.request.ssrRenderError != null) applyRecoveredErrorPolicy(this)
        this.send(transformed)
        return this
      }
      sendPage(this, await finishPage(head, result))
      return this
    } catch (err) {
      // The client is gone; there is nobody to answer and nothing to log
      if (err instanceof ClientDisconnectError) return this
      throw err
    }
  }
}

// Safe to repeat; a finished transform has already cleaned up
function release({ router, settle }: RenderResult) {
  settle()
  router.serverSsr?.cleanup()
}

// Reads the router before cleanup, and releases a result that has no body to finish
function describePage(result: RenderResult, maxPreloadLinks: number): PageHead {
  const { router, redirect, earlyRedirect, body } = result
  try {
    let head: PageHead
    if (earlyRedirect) {
      head = {
        status: earlyRedirect.status,
        headers: { location: earlyRedirect.href },
        preloadLinks: [],
      }
    } else if (redirect) {
      const resolved = router.resolveRedirect(redirect)
      head = {
        status: resolved.status,
        headers: {
          ...collectMatchHeaders(router, resolved.headers),
          location: resolved.headers.get('Location') ?? '/',
        },
        preloadLinks: [],
      }
    } else {
      head = {
        status: getSsrStatus(router),
        headers: { 'content-type': 'text/html; charset=utf-8', ...collectMatchHeaders(router) },
        preloadLinks: collectPreloadLinks(router, maxPreloadLinks),
      }
    }
    if (!body) release(result)
    return head
  } catch (err) {
    release(result)
    throw err
  }
}

async function finishPage(head: PageHead, result: RenderResult): Promise<RenderedPage> {
  const { router, body, signal, bufferedNonce, recovered } = result
  // Redirects and HEAD requests have no body
  if (!body || bufferedNonce === undefined) {
    return {
      ...head,
      html: '',
      cspHashes: { scripts: [], styles: [] },
      recoveredError: false,
      cacheable: false,
    }
  }
  let document: string
  try {
    document = await text(transformBody(router, body, signal))
  } catch (err) {
    throw signal.reason ?? err
  } finally {
    release(result)
  }
  const { html, scriptHashes, styleHashes } = hashNoncedInlineContent(document, bufferedNonce)
  return {
    ...head,
    html,
    cspHashes: { scripts: scriptHashes, styles: styleHashes },
    recoveredError: recovered.error,
    cacheable: head.status === 200 && !recovered.error && head.headers['set-cookie'] === undefined,
  }
}

function applyPageHead(reply: FastifyReply, { status, headers, preloadLinks }: PageHead) {
  reply.code(status)
  for (const [key, value] of Object.entries(headers)) reply.header(key, value)
  if (preloadLinks.length === 0) return
  const existing = reply.getHeader('link')
  const prior = Array.isArray(existing) ? existing : existing ? [String(existing)] : []
  reply.header('link', [...prior, ...preloadLinks].join(', '))
}

function sendPage(reply: FastifyReply, page: RenderedPage) {
  const { request } = reply
  const { location } = page.headers
  if (location !== undefined) {
    reply.redirect(String(location), page.status)
    return
  }
  if (request.method === 'HEAD') {
    reply.send('')
    return
  }
  request.ssrCspHashes = page.cspHashes
  applyCollectedCspHashes(reply)
  // Another request may have rendered this page, and the onSend policy reads the error from this one
  if (page.recoveredError) request.ssrRenderError ??= new Error('SSR render error')
  if (request.ssrRenderError != null) applyRecoveredErrorPolicy(reply)
  reply.send(page.html)
}

// Calls router.serverSsr.cleanup() once the document is complete
function transformBody(router: AnyRouter, body: RenderedBody, signal: AbortSignal) {
  return transformPipeableStreamWithRouter(router, body.reactOut, {
    onAbort: body.abort,
    rendererSafePoint: 'script-close',
    signal,
  })
}

// Fastify picked the hooks and options, so TanStack must render the same route; returns a canonical href to redirect to
function resolveRouteMismatch(router: AnyRouter, request: FastifyRequest): string | undefined {
  const expected = request.routeOptions.config?.tanstack?.routeId
  if (expected === undefined) return undefined
  const location = router.latestLocation
  const [, rawParams, found] = router.getMatchedRoutes(location.pathname)
  // The not-found test router-core's matchRoutes applies; any Fastify route may answer with the 404 page
  if (!found || (found.path !== '/' && rawParams['**'])) return undefined
  if (found.id === expected) return undefined
  // Static segments take the route's own casing while param values stay as requested
  const canonical = router.buildLocation({
    to: found.fullPath,
    // The matched route is only known at runtime, so its params have no static type
    params: rawParams as never,
    search: true,
    hash: true,
  })
  // Search may re-serialize differently, so only a path difference is something a redirect can fix
  if (canonical.pathname !== location.pathname) return canonical.publicHref
  throw new Error(
    `Fastify matched route "${expected}" for ${request.url} but TanStack Router matched "${found.id}", and no redirect can reconcile them. Check that each route from getRoutes is named with its TanStack route id and that Fastify and the router agree on case sensitivity.`,
  )
}

function acceptsHtml(accept: string | undefined) {
  if (!accept?.trim()) return true
  // The most specific range naming text/html decides, as content negotiation ranks them
  let best: { rank: number; q: number } | undefined
  for (const range of accept.split(',')) {
    const [type = '', ...params] = range.split(';').map((part) => part.trim().toLowerCase())
    const rank = type === 'text/html' ? 3 : type === 'text/*' ? 2 : type === '*/*' ? 1 : 0
    if (rank === 0 || (best && best.rank >= rank)) continue
    const q = params.find((param) => param.startsWith('q='))
    best = { rank, q: q === undefined ? 1 : Number(q.slice(2)) }
  }
  return best !== undefined && !(best.q <= 0)
}

// A page whose SSR fell back to client rendering must not be stored by any cache
export function applyRecoveredErrorPolicy(reply: FastifyReply) {
  reply.header('cache-control', 'private, no-store')
  // CDNs read these ahead of Cache-Control
  reply.removeHeader('cdn-cache-control')
  reply.removeHeader('cloudflare-cdn-cache-control')
  reply.removeHeader('surrogate-control')
}

function resolveRenderMode(request: FastifyRequest): RenderMode {
  return request.routeOptions.config?.tanstack?.render ?? 'stream'
}

const noop = () => {}
const guardedTrees = new WeakSet<AnyRoute>()

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null)?.then === 'function'
}

// A rejection before dehydration attaches its handler would kill the process
function muteEarlyRejections(value: unknown) {
  if (value === null || typeof value !== 'object') return
  for (const entry of Object.values(value)) {
    if (isThenable(entry)) entry.then(noop, noop)
  }
}

// The route tree is shared across requests, so its loaders are wrapped on the first one only
function guardDeferredLoaders(router: AnyRouter) {
  if (guardedTrees.has(router.routeTree)) return
  guardedTrees.add(router.routeTree)
  for (const route of Object.values(router.routesById)) {
    const { loader } = route.options
    if (typeof loader === 'function') route.options.loader = guardLoader(loader)
    else if (typeof loader?.handler === 'function') {
      route.options.loader = { ...loader, handler: guardLoader(loader.handler) }
    }
  }
}

function guardLoader(loader: (...args: never[]) => unknown) {
  return (...args: never[]) => {
    const result = loader(...args)
    if (isThenable(result)) result.then(muteEarlyRejections, noop)
    else muteEarlyRejections(result)
    return result
  }
}

// Rewrites an existing CSP header only, so policy ownership stays with the app; safe to repeat
export function applyCollectedCspHashes(reply: FastifyReply) {
  const hashes = reply.request.ssrCspHashes
  const header = reply.getHeader('content-security-policy')
  if (!hashes || typeof header !== 'string' || header.length === 0) return
  reply.header('content-security-policy', rewriteCspHashes(header, hashes))
}

// Link headers let a CDN send 103 Early Hints before the HTML is ready
function collectPreloadLinks(router: AnyRouter, max: number): string[] {
  if (max <= 0) return []
  const manifest = router.ssr?.manifest
  const matches = _getRenderedMatches(router.stores.matches.get())
  const styles = new Map<string, string>()
  const scripts = new Map<string, string>()
  const heads: string[] = []
  for (const match of matches) {
    const route = manifest?.routes[match.routeId]
    if (manifest && route) {
      for (const css of route.css ?? []) {
        const { href, crossOrigin } = resolveManifestCssLink(css)
        styles.set(href, linkValue({ href, rel: 'preload', as: 'style', crossOrigin }))
      }
      for (const link of route.preloads ?? []) {
        const { href, rel, as, crossOrigin } = getScriptPreloadAttrs(manifest, link)
        scripts.set(href, linkValue({ href, rel, as, crossOrigin }))
      }
    }
    for (const attrs of Array.isArray(match.links) ? match.links : []) {
      const hint = headLinkHint(attrs)
      if (hint) heads.push(linkValue(hint))
    }
  }
  return [...new Set([...styles.values(), ...scripts.values(), ...heads])].slice(0, max)
}

interface LinkHint {
  href: string
  rel: string
  as?: string
  crossOrigin?: string
  type?: string
  integrity?: string
  referrerPolicy?: string
  fetchPriority?: string
}

const PRELOAD_AS = new Set(['fetch', 'font', 'image', 'script', 'style', 'track'])
const LINK_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

function stringAttr(attrs: object, name: string, alias?: string): string | undefined {
  const value: unknown = Reflect.get(attrs, name) ?? (alias ? Reflect.get(attrs, alias) : undefined)
  return typeof value === 'string' ? value : undefined
}

// Only rels a browser can act on before the HTML arrives become hints, and preload also needs a fetchable as
function headLinkHint(attrs: unknown): LinkHint | undefined {
  if (typeof attrs !== 'object' || attrs === null) return undefined
  const href = stringAttr(attrs, 'href')
  const rel = stringAttr(attrs, 'rel')
  if (!href || !rel) return undefined
  const tokens = rel.split(/\s+/)
  const as = stringAttr(attrs, 'as')
  let hint: LinkHint
  if (tokens.includes('modulepreload')) hint = { href, rel: 'modulepreload', as: 'script' }
  else if (tokens.includes('stylesheet')) hint = { href, rel: 'preload', as: 'style' }
  else if (tokens.includes('preload') && as && PRELOAD_AS.has(as))
    hint = { href, rel: 'preload', as }
  else if (tokens.includes('preload')) return undefined
  else if (tokens.includes('preconnect')) hint = { href, rel: 'preconnect' }
  else if (tokens.includes('dns-prefetch')) hint = { href, rel: 'dns-prefetch' }
  else return undefined
  return {
    ...hint,
    crossOrigin: stringAttr(attrs, 'crossOrigin', 'crossorigin'),
    type: stringAttr(attrs, 'type'),
    integrity: stringAttr(attrs, 'integrity'),
    referrerPolicy: stringAttr(attrs, 'referrerPolicy', 'referrerpolicy'),
    fetchPriority: stringAttr(attrs, 'fetchPriority', 'fetchpriority'),
  }
}

function linkParam(name: string, value: string | undefined) {
  if (!value) return name
  return LINK_TOKEN.test(value) ? `${name}=${value}` : `${name}=${JSON.stringify(value)}`
}

function linkValue(hint: LinkHint) {
  const parts = [`<${hint.href}>`, linkParam('rel', hint.rel)]
  if (hint.as) parts.push(linkParam('as', hint.as))
  if (hint.crossOrigin !== undefined) parts.push(linkParam('crossorigin', hint.crossOrigin))
  if (hint.type) parts.push(linkParam('type', hint.type))
  if (hint.integrity) parts.push(linkParam('integrity', hint.integrity))
  if (hint.referrerPolicy) parts.push(linkParam('referrerpolicy', hint.referrerPolicy))
  if (hint.fetchPriority) parts.push(linkParam('fetchpriority', hint.fetchPriority))
  return parts.join('; ')
}

// Called after router.load() via the router.ssr.manifest getter
function devStylesAssets(router: AnyRouter): ManifestRouteAssets | undefined {
  const ids = router.stores.matches.get().map((match) => match.routeId)
  if (ids.length === 0) return undefined
  return { css: [{ href: buildDevStylesHref(ids), [DEV_STYLES_ATTR]: true }] }
}

// Per-route `headers()` from resolved match state
function collectMatchHeaders(router: AnyRouter, ...extra: Headers[]) {
  const matchHeaders = _getRenderedMatches(router.stores.matches.get()).map(
    (match) => match.headers,
  )
  const merged = mergeHeaders(...matchHeaders, ...extra)
  const headers: PageHead['headers'] = {}

  for (const [key, value] of merged) {
    if (key === 'content-type') continue
    if (key === 'location') continue
    if (key === 'set-cookie') continue
    headers[key] = value
  }

  const setCookies = merged.getSetCookie()
  if (setCookies.length) headers['set-cookie'] = setCookies
  return headers
}
