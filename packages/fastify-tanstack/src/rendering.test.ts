import { createHash } from 'node:crypto'
import { get } from 'node:http'
import type { AddressInfo } from 'node:net'
import { text } from 'node:stream/consumers'
import { runInNewContext } from 'node:vm'
import type { RenderFunction, RuntimeConfig } from '@fastify/vite'
import Fastify from 'fastify'
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
  createRouter,
  createRoute as createTanStackRoute,
  notFound,
  redirect,
  stripSearchParams,
  useLocation,
  useRouter,
} from '@tanstack/react-router'
import { rootRouteId } from '@tanstack/router-core'
import type { AnyRoute, ServerManifest } from '@tanstack/router-core'
import type { FastifyInstance, FastifyReply, FastifyRequest, FastifyServerOptions } from 'fastify'
import { Fragment, Suspense, createElement } from 'react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { scanTags } from './csp.ts'
import { buildRoutesFromTree } from './build-routes.ts'
import {
  RenderTimeoutError,
  createHtmlFunction,
  applyCollectedCspHashes,
  createRenderFunction,
} from './rendering.ts'
import type { PageCache, RenderedPage, RendererOptions } from './rendering.ts'
import {
  createErrorHandler,
  createRoute,
  createRouteHandler,
  prepareClient,
  prepareServer,
} from './routing.ts'
import type { GetRoutes, TanStackClient } from './routing.ts'
import { defineSibling } from './sibling.ts'

const scope = {} as FastifyInstance
const config = { dev: false } as RuntimeConfig

function makeRouteTree() {
  const rootRoute = createRootRoute({
    component: () => createElement(Fragment, null, createElement(Outlet), createElement(Scripts)),
  })
  const indexRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    loader: () => ({ marker: 'nul-\x00-data' }),
    component: () => createElement('div', null, 'index-page'),
  })
  const redirectRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/go',
    loader: () => {
      throw redirect({ to: '/', headers: { 'x-extra': 'yes', 'set-cookie': 'sid=1' } })
    },
  })
  // Content resolves while the fallback still has a pending task; React 19 fires onAllReady twice here
  let resolved: string | undefined
  const contentPromise = new Promise<void>((resolve) =>
    setTimeout(() => {
      resolved = 'suspense-content'
      resolve()
    }, 10),
  )
  const Content = () => {
    if (!resolved) throw contentPromise
    return createElement('p', null, resolved)
  }
  const NeverFallback = () => {
    throw new Promise(() => {})
  }
  const suspenseRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/suspense',
    component: () =>
      createElement(Suspense, { fallback: createElement(NeverFallback) }, createElement(Content)),
  })
  // Still suspended when the disconnect test kills the socket mid-onAllReady wait
  let slowResolved: string | undefined
  const slowPromise = new Promise<void>((resolve) =>
    setTimeout(() => {
      slowResolved = 'slow-content'
      resolve()
    }, 200),
  )
  const SlowContent = () => {
    if (!slowResolved) throw slowPromise
    return createElement('p', null, slowResolved)
  }
  const slowRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/slow',
    component: () =>
      createElement(
        Suspense,
        { fallback: createElement('p', null, 'slow-fallback') },
        createElement(SlowContent),
      ),
  })
  // Slow sibling loader keeps router.load() pending across macrotasks while the rejection sits unhandled
  const deferredLayout = createTanStackRoute({
    getParentRoute: () => rootRoute,
    id: 'deferred-layout',
    loader: () => new Promise((resolve) => setTimeout(resolve, 15)),
  })
  const deferredRejectRoute = createTanStackRoute({
    getParentRoute: () => deferredLayout,
    path: '/deferred-reject',
    loader: () => ({ deferred: Promise.reject(new Error('deferred-fail')) }),
    component: () => createElement('div', null, 'deferred-page'),
  })
  const deferredRejectObjectRoute = createTanStackRoute({
    getParentRoute: () => deferredLayout,
    path: '/deferred-reject-object',
    loader: { handler: () => ({ deferred: Promise.reject(new Error('deferred-fail')) }) },
    component: () => createElement('div', null, 'deferred-object-page'),
  })
  const throwsRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/throws',
    loader: () => {
      throw new Error('loader-fail')
    },
    errorComponent: () => createElement('p', null, 'route-error'),
    component: () => createElement('p', null, 'never'),
  })
  const notFoundRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/gone',
    loader: () => {
      throw notFound()
    },
    notFoundComponent: () => createElement('p', null, 'route-not-found'),
    component: () => createElement('p', null, 'never'),
  })
  const hangRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/hang',
    loader: ({ abortController }) => {
      hungLoaderSignals.push(abortController.signal)
      return new Promise(() => {})
    },
    component: () => createElement('p', null, 'never'),
  })
  const Broken = () => {
    throw new Error('component-fail')
  }
  const recoveredRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/recovered',
    component: () =>
      createElement(
        Suspense,
        { fallback: createElement('p', null, 'recovered-fallback') },
        createElement(Broken),
      ),
  })
  const deferredRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/deferred',
    loader: () => ({
      later: new Promise<string>((resolve) => setTimeout(resolve, 10, 'later-value')),
    }),
    component: () => createElement('div', null, 'deferred-shell'),
  })
  // A promise below the top level of loader data escapes the deferred check and holds serialization open
  const nestedPendingRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/nested-pending',
    loader: () => ({ outer: { pending: new Promise(() => {}) } }),
    component: () => createElement('div', null, 'nested-page'),
  })
  return rootRoute.addChildren([
    indexRoute,
    deferredRoute,
    nestedPendingRoute,
    redirectRoute,
    suspenseRoute,
    slowRoute,
    deferredLayout.addChildren([deferredRejectRoute, deferredRejectObjectRoute]),
    throwsRoute,
    notFoundRoute,
    hangRoute,
    recoveredRoute,
  ])
}

const hungLoaderSignals: AbortSignal[] = []

const TRICKY = '</script><script>globalThis.pwned=1</script>\u2028\x00end'

// A full document, so HeadContent and hoisted styles land where a real app puts them
function makeDocumentTree() {
  const rootRoute = createRootRoute({
    shellComponent: ({ children }: { children: ReactNode }) =>
      createElement(
        'html',
        null,
        createElement('head', null, createElement(HeadContent)),
        createElement('body', null, children, createElement(Scripts)),
      ),
  })
  let resolved = false
  const pending = new Promise<void>((resolve) =>
    setTimeout(() => {
      resolved = true
      resolve()
    }, 20),
  )
  const Late = () => {
    if (!resolved) throw pending
    return createElement('p', null, 'late-content')
  }
  // React only emits a precedence style whose nonce matches the render's style nonce
  const PageStyle = () =>
    createElement(
      'style',
      { href: 'page-style', precedence: 'default', nonce: useRouter().options.ssr?.nonce },
      '.page{color:red}',
    )
  const pageRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    loader: () => ({ tricky: TRICKY }),
    component: () =>
      createElement(
        Fragment,
        null,
        createElement(PageStyle),
        createElement('div', { dangerouslySetInnerHTML: { __html: INJECTED } }),
        createElement(
          Suspense,
          { fallback: createElement('p', null, 'late-fallback') },
          createElement(Late),
        ),
      ),
  })
  return rootRoute.addChildren([pageRoute])
}

const INJECTED = '<script>globalThis.injected=1</script>'

// The document tree without Suspense, deferred data or hoisted styles
function makeStaticDocumentTree(options: { headers?: Record<string, string> } = {}) {
  const { headers } = options
  const rootRoute = createRootRoute({
    head: () => ({ meta: [{ title: 'static-doc' }] }),
    headers: headers ? () => headers : undefined,
    shellComponent: ({ children }: { children: ReactNode }) =>
      createElement(
        'html',
        null,
        createElement('head', null, createElement(HeadContent)),
        createElement('body', null, children, createElement(Scripts)),
      ),
  })
  const PageStyle = () =>
    createElement('style', {
      nonce: useRouter().options.ssr?.nonce,
      dangerouslySetInnerHTML: { __html: '.page{color:red}' },
    })
  const pageRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    loader: () => ({ tricky: TRICKY }),
    component: () =>
      createElement(
        Fragment,
        null,
        createElement(PageStyle),
        createElement('div', { dangerouslySetInnerHTML: { __html: INJECTED } }),
        createElement('p', null, 'static-content'),
      ),
  })
  return rootRoute.addChildren([pageRoute])
}

// Matches below an errored or notFound match never render, so their headers and assets must not leak
function makeTerminalTree() {
  const rootRoute = createRootRoute({
    headers: () => ({ 'x-root': 'yes' }),
    component: () => createElement(Fragment, null, createElement(Outlet), createElement(Scripts)),
  })
  const erroredParent = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/errored',
    loader: () => {
      throw new Error('parent-fail')
    },
    headers: () => ({ 'x-parent': 'yes' }),
    errorComponent: () => createElement('p', null, 'parent-error'),
    component: () => createElement(Outlet),
  })
  const erroredChild = createTanStackRoute({
    getParentRoute: () => erroredParent,
    path: '/child',
    headers: () => ({ 'x-child': 'yes' }),
    component: () => createElement('p', null, 'child'),
  })
  const missingParent = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/missing-parent',
    loader: () => {
      throw notFound()
    },
    headers: () => ({ 'x-parent': 'yes' }),
    notFoundComponent: () => createElement('p', null, 'parent-not-found'),
    component: () => createElement(Outlet),
  })
  const missingChild = createTanStackRoute({
    getParentRoute: () => missingParent,
    path: '/child',
    headers: () => ({ 'x-child': 'yes' }),
    component: () => createElement('p', null, 'child'),
  })
  const locationRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/where',
    component: () => createElement('p', null, `at:${useLocation().href}`),
  })
  return rootRoute.addChildren([
    erroredParent.addChildren([erroredChild]),
    missingParent.addChildren([missingChild]),
    locationRoute,
  ])
}

// Suspends until ms after its first render, then shows value
function delayed(ms: number, value: string) {
  let settled = false
  let pending: Promise<void> | undefined
  return function Delayed() {
    pending ??= new Promise<void>((resolve) =>
      setTimeout(() => {
        settled = true
        resolve()
      }, ms),
    )
    if (!settled) throw pending
    return createElement('p', null, value)
  }
}

// A fast boundary flushes before the deferred data resolves and a slow one only well after it
function makeOrderedTree() {
  const rootRoute = createRootRoute({
    shellComponent: ({ children }: { children: ReactNode }) =>
      createElement(
        'html',
        null,
        createElement('head', null, createElement(HeadContent)),
        createElement('body', null, children, createElement(Scripts)),
      ),
  })
  const Fast = delayed(5, 'fast-content')
  const Slow = delayed(300, 'slow-content')
  const pageRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    loader: () => ({
      later: new Promise<string>((resolve) => setTimeout(resolve, 60, 'deferred-value')),
    }),
    component: () =>
      createElement(
        Fragment,
        null,
        createElement(
          Suspense,
          { fallback: createElement('p', null, 'fast-fallback') },
          createElement(Fast),
        ),
        createElement(
          Suspense,
          { fallback: createElement('p', null, 'slow-fallback') },
          createElement(Slow),
        ),
      ),
  })
  return rootRoute.addChildren([pageRoute])
}

// Head links that Start turns into early hints, next to ones it leaves out
function makeHintTree() {
  const rootRoute = createRootRoute({
    head: () => ({
      links: [
        { rel: 'preload', href: '/font.woff2', as: 'font', crossOrigin: 'anonymous' },
        { rel: 'stylesheet', href: '/a.css' },
        { rel: 'preconnect', href: 'https://cdn.example' },
        { rel: 'icon', href: '/favicon.ico' },
        { rel: 'preload', href: '/no-as.bin' },
        { rel: 'preload', href: '/doc.html', as: 'document' },
      ],
    }),
    component: () => createElement(Fragment, null, createElement(Outlet), createElement(Scripts)),
  })
  const indexRoute = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/',
    head: () => ({ links: [{ rel: 'modulepreload', href: '/page.js' }] }),
    component: () => createElement('p', null, 'hint-page'),
  })
  return rootRoute.addChildren([indexRoute])
}

function makeClient(
  routeTree: () => AnyRoute = makeRouteTree,
  manifest: ServerManifest = { routes: { [rootRouteId]: { scripts: [] } } },
): TanStackClient {
  return {
    createAppRouter: () => createRouter({ routeTree: routeTree() }),
    _manifest: manifest,
  } as unknown as TanStackClient
}

interface ReplyState {
  status: number
  headers: Record<string, unknown>
  sent: unknown
  redirected?: { href: string; status: number }
}

function makeReply(
  render: RenderFunction,
  options: {
    url?: string
    method?: string
    renderMode?: string
    headers?: Record<string, string>
  } = {},
) {
  const state: ReplyState = { status: 200, headers: {}, sent: undefined }
  const reply = {
    request: {
      url: options.url ?? '/',
      method: options.method ?? 'GET',
      protocol: 'http',
      host: 'localhost',
      headers: options.headers ?? {},
      routeOptions: { config: { tanstack: { render: options.renderMode } } },
    },
    raw: { writableEnded: false, once() {} },
    log: { error() {} },
    code(status: number) {
      state.status = status
      return reply
    },
    type(value: string) {
      state.headers['content-type'] = value
      return reply
    },
    header(key: string, value: unknown) {
      state.headers[key.toLowerCase()] = value
      return reply
    },
    getHeader(key: string) {
      return state.headers[key.toLowerCase()]
    },
    removeHeader(key: string) {
      delete state.headers[key.toLowerCase()]
      return reply
    },
    redirect(href: string, status: number) {
      state.redirected = { href, status }
      return reply
    },
    send(payload: unknown) {
      state.sent = payload
      return reply
    },
    render,
  }
  return { reply: reply as unknown as FastifyReply, state }
}

async function makeFunctions(
  options: RendererOptions = {},
  client = makeClient(),
  runtime: RuntimeConfig = config,
) {
  const render = await createRenderFunction(client, scope, runtime, options)
  const html = await createHtmlFunction('', scope, runtime, options)
  return { render, html }
}

const sha256 = (body: string) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`

function inlineBodies(html: string, name: 'script' | 'style') {
  return scanTags(html)
    .filter((tag) => tag.name === name && tag.body && !tag.attrs.some((a) => a.name === 'src'))
    .map((tag) => html.slice(tag.body?.start, tag.body?.end))
    .filter((body) => body.length > 0)
}

function directive(header: string, name: string) {
  return header
    .split(';')
    .map((part) => part.trim().split(/\s+/))
    .find(([directiveName]) => directiveName === name)
}

// Runs the router's inline scripts as a browser would, then reads the dehydrated loader data back
function readDehydratedLoaderData(html: string) {
  const sandbox: Record<string, unknown> = {}
  sandbox.self = sandbox
  sandbox.document = { currentScript: { remove() {}, previousElementSibling: null } }
  for (const body of inlineBodies(html, 'script')) {
    if (body.includes('$_TSR')) runInNewContext(body, sandbox)
  }
  const tsr = sandbox.$_TSR as { router: { matches: Array<{ l?: unknown }> } }
  return tsr.router.matches.map((match) => match.l).find(Boolean)
}

describe('createHtmlFunction', () => {
  it('streams the rendered page with dehydrated loader data', async () => {
    const { render, html } = await makeFunctions()
    const { reply, state } = makeReply(render)
    await html.call(reply)
    const body = await text(state.sent as NodeJS.ReadableStream)
    expect(body).toContain('index-page')
    expect(body).toContain('marker')
    expect(state.status).toBe(200)
  })

  it('applies redirect headers and match headers on the redirect path', async () => {
    const { render, html } = await makeFunctions()
    const { reply, state } = makeReply(render, { url: '/go' })
    await html.call(reply)
    expect(state.redirected).toEqual({ href: '/', status: 307 })
    expect(state.headers['x-extra']).toBe('yes')
    expect(state.headers['set-cookie']).toEqual(['sid=1'])
    expect(state.sent).toBe(undefined)
  })

  it('propagates the router status code for unmatched URLs', async () => {
    const { render, html } = await makeFunctions()
    const { reply, state } = makeReply(render, { url: '/missing' })
    await html.call(reply)
    expect(state.status).toBe(404)
  })

  it('sends headers only for HEAD requests', async () => {
    const { render, html } = await makeFunctions()
    const { reply, state } = makeReply(render, { method: 'HEAD' })
    await html.call(reply)
    expect(state.sent).toBe('')
    expect(state.status).toBe(200)
  })

  it('survives a client disconnect while React waits for onAllReady', async () => {
    const caught: unknown[] = []
    const onCaught = (err: unknown) => caught.push(err)
    process.on('uncaughtException', onCaught)
    process.on('unhandledRejection', onCaught)
    const server = Fastify()
    try {
      const { render, html } = await makeFunctions()
      server.decorateReply('render', render)
      server.get('/slow', function (_req, reply) {
        return html.call(reply)
      })
      await server.listen({ port: 0, host: '127.0.0.1' })
      const { port } = server.server.address() as AddressInfo
      // Bot UA takes the onAllReady path; the disconnect lands while content is still suspended
      const req = get({
        host: '127.0.0.1',
        port,
        path: '/slow',
        headers: { 'user-agent': 'Googlebot/2.1' },
      })
      req.on('error', () => {})
      await new Promise((resolve) => setTimeout(resolve, 50))
      req.destroy()
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(caught).toEqual([])
      const after = await server.inject({ method: 'GET', url: '/slow' })
      expect(after.statusCode).toBe(200)
      expect(after.body).toContain('slow-content')
    } finally {
      process.off('uncaughtException', onCaught)
      process.off('unhandledRejection', onCaught)
      await server.close()
    }
  })

  for (const [form, url, marker] of [
    ['function', '/deferred-reject', 'deferred-page'],
    ['object', '/deferred-reject-object', 'deferred-object-page'],
  ]) {
    it(`keeps an early-rejecting deferred promise of a ${form}-form loader from going unhandled`, async () => {
      const rejections: unknown[] = []
      const onRejection = (reason: unknown) => rejections.push(reason)
      process.on('unhandledRejection', onRejection)
      try {
        const { render, html } = await makeFunctions()
        const { reply, state } = makeReply(render, { url })
        await html.call(reply)
        const body = await text(state.sent as NodeJS.ReadableStream)
        expect(body).toContain(marker)
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(rejections).toEqual([])
      } finally {
        process.removeListener('unhandledRejection', onRejection)
      }
    })
  }

  it('aborts a hung loader at the timeout and answers 504', async () => {
    hungLoaderSignals.length = 0
    const server = Fastify()
    try {
      const { render, html } = await makeFunctions({ timeout: 50 })
      server.decorateReply('render', render)
      server.get('/hang', function (_req, reply) {
        return html.call(reply)
      })
      const started = Date.now()
      const res = await server.inject({ method: 'GET', url: '/hang' })
      expect(res.statusCode).toBe(504)
      expect(Date.now() - started).toBeLessThan(1000)
      expect(hungLoaderSignals.at(-1)?.aborted).toBe(true)
    } finally {
      await server.close()
    }
  })

  it('rejects the render with a RenderTimeoutError', async () => {
    const { render, html } = await makeFunctions({ timeout: 20 })
    const { reply } = makeReply(render, { url: '/hang' })
    await expect(html.call(reply)).rejects.toBeInstanceOf(RenderTimeoutError)
  })

  it('aborts a hung loader when the client disconnects', async () => {
    hungLoaderSignals.length = 0
    const handlerErrors: unknown[] = []
    const server = Fastify()
    server.setErrorHandler((err, _req, reply) => {
      handlerErrors.push(err)
      reply.send(err)
    })
    try {
      const { render, html } = await makeFunctions({ timeout: 0 })
      server.decorateReply('render', render)
      server.get('/hang', function (_req, reply) {
        return html.call(reply)
      })
      await server.listen({ port: 0, host: '127.0.0.1' })
      const { port } = server.server.address() as AddressInfo
      const req = get({ host: '127.0.0.1', port, path: '/hang' })
      req.on('error', () => {})
      await vi.waitFor(() => expect(hungLoaderSignals).toHaveLength(1))
      req.destroy()
      await vi.waitFor(() => expect(hungLoaderSignals[0]?.aborted).toBe(true))
      expect(handlerErrors).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('takes the full-render path for bots', async () => {
    const { render, html } = await makeFunctions({}, makeClient(makeDocumentTree))
    const human = makeReply(render)
    await html.call(human.reply)
    const humanBody = await text(human.state.sent as NodeJS.ReadableStream)
    expect(humanBody).toContain('late-fallback')
    expect(humanBody).toContain('late-content')
    const bot = makeReply(render, { headers: { 'user-agent': 'Googlebot/2.1' } })
    await html.call(bot.reply)
    const botBody = await text(bot.state.sent as NodeJS.ReadableStream)
    expect(botBody).toContain('late-content')
    expect(botBody).not.toContain('late-fallback')
  })

  it('sends text/html with a utf-8 charset', async () => {
    const { render, html } = await makeFunctions()
    const { reply, state } = makeReply(render)
    await html.call(reply)
    expect(state.headers['content-type']).toBe('text/html; charset=utf-8')
  })

  it('skips headers and preload links of matches below an errored or notFound match', async () => {
    const manifest: ServerManifest = {
      routes: {
        [rootRouteId]: { scripts: [], preloads: ['/root.js'] },
        '/errored': { preloads: ['/parent.js'] },
        '/errored/child': { preloads: ['/child.js'] },
        '/missing-parent': { preloads: ['/parent.js'] },
        '/missing-parent/child': { preloads: ['/child.js'] },
      },
    }
    const { render, html } = await makeFunctions({}, makeClient(makeTerminalTree, manifest))
    for (const [url, status] of [
      ['/errored/child', 500],
      ['/missing-parent/child', 404],
    ] as const) {
      const { reply, state } = makeReply(render, { url })
      await html.call(reply)
      expect(state.status).toBe(status)
      expect(state.headers['x-root']).toBe('yes')
      expect(state.headers['x-parent']).toBe('yes')
      expect(state.headers['x-child']).toBeUndefined()
      expect(state.headers.link).toBe(
        '</root.js>; rel=modulepreload, </parent.js>; rel=modulepreload',
      )
    }
  })

  it('answers a protocol-relative path with a same-origin 308 to its normalized form', async () => {
    const { render, html } = await makeFunctions({}, makeClient(makeTerminalTree))
    for (const [url, location] of [
      ['//cards/abc', '/cards/abc'],
      ['//cards/abc?q=1#h', '/cards/abc?q=1#h'],
      ['//evil.com/x', '/evil.com/x'],
      ['///evil.com', '/evil.com'],
      ['//\\evil.com', '/%5Cevil.com'],
    ]) {
      const { reply, state } = makeReply(render, { url })
      await html.call(reply)
      expect(state.redirected).toEqual({ href: location, status: 308 })
      expect(state.sent).toBeUndefined()
    }
  })

  it('renders a backslash path that is not protocol-relative as an ordinary unmatched path', async () => {
    const { render, html } = await makeFunctions({}, makeClient(makeTerminalTree))
    for (const url of ['/\\evil.com/x', '/\\/evil.com']) {
      const { reply, state } = makeReply(render, { url })
      await html.call(reply)
      expect(state.redirected).toBeUndefined()
      expect(state.status).toBe(404)
    }
  })

  it('decodes and resolves the path the way TanStack Start does, with no redirect hop', async () => {
    const { render, html } = await makeFunctions({}, makeClient(makeTerminalTree))
    for (const url of ['/wh%65re', '/a/../where']) {
      const { reply, state } = makeReply(render, { url })
      await html.call(reply)
      expect(state.redirected).toBeUndefined()
      expect(state.status).toBe(200)
      expect(await text(state.sent as NodeJS.ReadableStream)).toContain('at:/where')
    }
  })

  it('keeps the path, query and hash of an ordinary URL', async () => {
    const { render, html } = await makeFunctions({}, makeClient(makeTerminalTree))
    const { reply, state } = makeReply(render, { url: '/where?a=1&b=two#frag' })
    await html.call(reply)
    const body = await text(state.sent as NodeJS.ReadableStream)
    expect(state.status).toBe(200)
    expect(body).toContain('at:/where?a=1&amp;b=two#frag')
  })

  it('flushes deferred loader data at the first script close after it resolves', async () => {
    const { render, html } = await makeFunctions({}, makeClient(makeOrderedTree))
    const { reply, state } = makeReply(render)
    await html.call(reply)
    const body = await text(state.sent as NodeJS.ReadableStream)
    const fast = body.indexOf('<p>fast-content</p>')
    const deferred = body.indexOf('deferred-value')
    const slow = body.indexOf('<p>slow-content</p>')
    expect(fast).toBeGreaterThan(-1)
    expect(deferred).toBeGreaterThan(fast)
    expect(slow).toBeGreaterThan(deferred)
    expect(body.indexOf('</body></html>')).toBeGreaterThan(slow)
  })

  it('walks a shared route tree once across requests', async () => {
    const routeTree = makeRouteTree()
    const byIdObjects = new Set<unknown>()
    const client = {
      createAppRouter: () => {
        const router = createRouter({ routeTree })
        byIdObjects.add(router.routesById)
        return router
      },
      _manifest: { routes: { [rootRouteId]: { scripts: [] } } },
    } as unknown as TanStackClient
    const { render, html } = await makeFunctions({}, client)
    const first = makeReply(render)
    await html.call(first.reply)
    await text(first.state.sent as NodeJS.ReadableStream)
    const values = vi.spyOn(Object, 'values')
    try {
      const second = makeReply(render)
      await html.call(second.reply)
      await text(second.state.sent as NodeJS.ReadableStream)
      const walks = values.mock.calls.filter(([arg]) => byIdObjects.has(arg))
      expect(walks).toEqual([])
    } finally {
      values.mockRestore()
    }
  })

  it('adds preload-capable head links of the rendered matches to the Link header', async () => {
    const manifest = { routes: { [rootRouteId]: { scripts: [], css: ['/a.css'] } } }
    const { render, html } = await makeFunctions({}, makeClient(makeHintTree, manifest))
    const { reply, state } = makeReply(render)
    await html.call(reply)
    expect(state.headers.link).toBe(
      [
        '</a.css>; rel=preload; as=style',
        '</font.woff2>; rel=preload; as=font; crossorigin=anonymous',
        '<https://cdn.example>; rel=preconnect',
        '</page.js>; rel=modulepreload; as=script',
      ].join(', '),
    )
  })

  it('sends no Link header in dev', async () => {
    const manifest = { routes: { [rootRouteId]: { scripts: [], preloads: ['/a.js'] } } }
    const { render, html } = await makeFunctions({}, makeClient(makeHintTree, manifest), {
      dev: true,
    } as RuntimeConfig)
    const { reply, state } = makeReply(render)
    await html.call(reply)
    expect(state.status).toBe(200)
    expect(state.headers.link).toBeUndefined()
  })

  it('emits Link preload headers from the matched manifest routes', async () => {
    const manifest = {
      routes: { [rootRouteId]: { scripts: [], css: ['/a.css'], preloads: ['/a.js', '/b.js'] } },
    }
    const { render, html } = await makeFunctions({}, makeClient(makeRouteTree, manifest))
    const { reply, state } = makeReply(render, { method: 'HEAD' })
    state.headers.link = '<https://cdn.example>; rel=preconnect'
    await html.call(reply)
    expect(state.headers.link).toBe(
      '<https://cdn.example>; rel=preconnect, </a.css>; rel=preload; as=style, </a.js>; rel=modulepreload, </b.js>; rel=modulepreload',
    )

    const capped = await makeFunctions({ maxPreloadLinks: 1 }, makeClient(makeRouteTree, manifest))
    const second = makeReply(capped.render)
    await capped.html.call(second.reply)
    expect(second.state.headers.link).toBe('</a.css>; rel=preload; as=style')
  })
})

describe('buffered render', () => {
  const options: RendererOptions = {}
  it('buffers when the route requests it and rewrites an existing CSP header', async () => {
    const { render, html } = await makeFunctions(options)
    const { reply, state } = makeReply(render, { renderMode: 'buffered' })
    state.headers['content-security-policy'] = "script-src 'self'"
    await html.call(reply)
    expect(typeof state.sent).toBe('string')
    expect(state.sent).toContain('index-page')
    expect(state.sent).not.toContain('\x00')
    expect(state.headers['content-type']).toBe('text/html; charset=utf-8')
    expect(state.headers['content-security-policy']).toContain('sha256-')
  })
  it('pipes once when React fires onAllReady twice', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { render, html } = await makeFunctions(options)
      const { reply, state } = makeReply(render, { url: '/suspense', renderMode: 'buffered' })
      await html.call(reply)
      expect(state.sent).toContain('suspense-content')
      const pipeErrors = errorSpy.mock.calls.filter((call) =>
        call.some((arg) => String(arg).includes('piping to one writable stream')),
      )
      expect(pipeErrors).toEqual([])
    } finally {
      errorSpy.mockRestore()
    }
  })
  it('finishes a buffered render quietly when the client disconnects', async () => {
    const handlerErrors: unknown[] = []
    const server = Fastify()
    server.setErrorHandler((err, _req, reply) => {
      handlerErrors.push(err)
      reply.send(err)
    })
    try {
      const { render, html } = await makeFunctions(options)
      server.decorateReply('render', render)
      server.get('/slow', { config: { tanstack: { render: 'buffered' } } }, function (_req, reply) {
        return html.call(reply)
      })
      await server.listen({ port: 0, host: '127.0.0.1' })
      const { port } = server.server.address() as AddressInfo
      const req = get({ host: '127.0.0.1', port, path: '/slow' })
      req.on('error', () => {})
      await new Promise((resolve) => setTimeout(resolve, 50))
      req.destroy()
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(handlerErrors).toEqual([])
    } finally {
      await server.close()
    }
  })
  it('renders the error component with 500 when a loader throws', async () => {
    const { render, html } = await makeFunctions(options)
    const { reply, state } = makeReply(render, { url: '/throws', renderMode: 'buffered' })
    await html.call(reply)
    expect(state.status).toBe(500)
    expect(state.sent).toContain('route-error')
  })
  it('renders the not-found component with 404 when a loader throws notFound()', async () => {
    const { render, html } = await makeFunctions(options)
    const { reply, state } = makeReply(render, { url: '/gone', renderMode: 'buffered' })
    await html.call(reply)
    expect(state.status).toBe(404)
    expect(state.sent).toContain('route-not-found')
  })
  it('marks a recovered render error and keeps the page out of caches', async () => {
    const { render, html } = await makeFunctions(options)
    const { reply, state } = makeReply(render, { url: '/recovered', renderMode: 'buffered' })
    state.headers['cloudflare-cdn-cache-control'] = 'max-age=600'
    await html.call(reply)
    expect(state.sent).toContain('recovered-fallback')
    expect(state.status).toBe(200)
    expect(state.headers['cache-control']).toBe('private, no-store')
    expect(state.headers['cloudflare-cdn-cache-control']).toBeUndefined()
    expect(reply.request.ssrRenderError).toBeInstanceOf(Error)
  })

  it('applies redirect headers and match headers on the redirect path', async () => {
    const { render, html } = await makeFunctions(options)
    const { reply, state } = makeReply(render, { url: '/go', renderMode: 'buffered' })
    await html.call(reply)
    expect(state.redirected).toEqual({ href: '/', status: 307 })
    expect(state.headers['x-extra']).toBe('yes')
    expect(state.headers['set-cookie']).toEqual(['sid=1'])
    expect(state.sent).toBe(undefined)
  })

  it('propagates the router status code for unmatched URLs', async () => {
    const { render, html } = await makeFunctions(options)
    const { reply, state } = makeReply(render, { url: '/missing', renderMode: 'buffered' })
    await html.call(reply)
    expect(state.status).toBe(404)
    expect(typeof state.sent).toBe('string')
  })

  it('sends headers only for HEAD requests', async () => {
    const { render, html } = await makeFunctions(options)
    const { reply, state } = makeReply(render, { method: 'HEAD', renderMode: 'buffered' })
    await html.call(reply)
    expect(state.sent).toBe('')
    expect(state.status).toBe(200)
  })

  it('emits Link preload headers from the matched manifest routes', async () => {
    const manifest = {
      routes: { [rootRouteId]: { scripts: [], css: ['/a.css'], preloads: ['/a.js'] } },
    }
    const { render, html } = await makeFunctions(options, makeClient(makeRouteTree, manifest))
    const { reply, state } = makeReply(render, { renderMode: 'buffered' })
    await html.call(reply)
    expect(state.headers.link).toBe('</a.css>; rel=preload; as=style, </a.js>; rel=modulepreload')
    expect(state.sent).toContain('index-page')
  })

  it('aborts a hung loader at the timeout and answers 504', async () => {
    hungLoaderSignals.length = 0
    const server = Fastify()
    try {
      const { render, html } = await makeFunctions({ ...options, timeout: 50 })
      server.decorateReply('render', render)
      server.get('/hang', { config: { tanstack: { render: 'buffered' } } }, function (_req, reply) {
        return html.call(reply)
      })
      const res = await server.inject({ method: 'GET', url: '/hang' })
      expect(res.statusCode).toBe(504)
      expect(hungLoaderSignals.at(-1)?.aborted).toBe(true)
    } finally {
      await server.close()
    }
  })

  it('times out while serialization still waits on loader data', async () => {
    const { render, html } = await makeFunctions({ ...options, timeout: 50 })
    const { reply } = makeReply(render, { url: '/nested-pending', renderMode: 'buffered' })
    await expect(html.call(reply)).rejects.toBeInstanceOf(RenderTimeoutError)
  })

  it('streams deferred loader data into the buffered document', async () => {
    const { render, html } = await makeFunctions(options)
    const { reply, state } = makeReply(render, { url: '/deferred', renderMode: 'buffered' })
    await html.call(reply)
    expect(state.sent).toContain('deferred-shell')
    expect(state.sent).toContain('later-value')
  })

  it('renders with a private nonce and strips it whether or not a CSP header is set yet', async () => {
    const { render, html } = await makeFunctions(options, makeClient(makeStaticDocumentTree))
    const bare = makeReply(render, { renderMode: 'buffered' })
    await html.call(bare.reply)
    expect(bare.state.sent).toContain('static-content')
    expect(bare.state.sent).not.toMatch(/\snonce=/i)
    expect(bare.state.headers['content-security-policy']).toBeUndefined()
    expect(bare.reply.request.ssrCspHashes?.scripts.length).toBeGreaterThan(0)

    const guarded = makeReply(render, { renderMode: 'buffered' })
    guarded.state.headers['content-security-policy'] = "script-src 'self'"
    await html.call(guarded.reply)
    expect(guarded.state.sent).not.toMatch(/\snonce=/i)
    expect(guarded.state.headers['content-security-policy']).toContain('sha256-')
  })

  it('hashes for a CSP header that a route headers() adds after the render starts', async () => {
    const policy = "script-src 'self'; style-src 'self'"
    const { render, html } = await makeFunctions(
      options,
      makeClient(() => makeStaticDocumentTree({ headers: { 'content-security-policy': policy } })),
    )
    const { reply, state } = makeReply(render, { renderMode: 'buffered' })
    await html.call(reply)
    const csp = state.headers['content-security-policy'] as string
    const body = state.sent as string
    const scripts = inlineBodies(body, 'script').filter((b) => b !== 'globalThis.injected=1')
    expect(scripts.length).toBeGreaterThan(0)
    for (const script of scripts) expect(directive(csp, 'script-src')).toContain(sha256(script))
    expect(directive(csp, 'style-src')).toContain(sha256('.page{color:red}'))
    expect(body).not.toMatch(/\snonce=/i)
  })
})

describe('CSP', () => {
  const header = "default-src 'self'; script-src 'self' 'nonce-hdr'; style-src 'self' 'nonce-hdr'"

  it('puts the configured nonce on every script and style a streamed render emits', async () => {
    const { render, html } = await makeFunctions(
      { nonce: () => 'hdr' },
      makeClient(makeDocumentTree),
    )
    const { reply, state } = makeReply(render)
    await html.call(reply)
    const body = await text(state.sent as NodeJS.ReadableStream)
    expect(body).toContain('late-content')
    const tags = scanTags(body).filter(
      (tag) =>
        (tag.name === 'script' || tag.name === 'style') &&
        body.slice(tag.body?.start, tag.body?.end) !== 'globalThis.injected=1',
    )
    expect(tags.length).toBeGreaterThan(2)
    for (const tag of tags) {
      expect(tag.attrs.find((attr) => attr.name === 'nonce')?.value).toBe('hdr')
    }
  })

  it('hashes every script and style a buffered render emits and leaves no nonce behind', async () => {
    const { render, html } = await makeFunctions(
      { nonce: () => 'hdr' },
      makeClient(makeDocumentTree),
    )
    const { reply, state } = makeReply(render, { renderMode: 'buffered' })
    state.headers['content-security-policy'] = header
    await html.call(reply)
    const body = state.sent as string
    const csp = state.headers['content-security-policy'] as string
    const scriptSrc = directive(csp, 'script-src') ?? []
    const styleSrc = directive(csp, 'style-src') ?? []

    const scripts = inlineBodies(body, 'script').filter((b) => b !== 'globalThis.injected=1')
    const styles = inlineBodies(body, 'style')
    expect(scripts.length).toBeGreaterThan(0)
    expect(styles).toContain('.page{color:red}')
    for (const script of scripts) expect(scriptSrc).toContain(sha256(script))
    for (const style of styles) expect(styleSrc).toContain(sha256(style))
    expect(scriptSrc.filter((value) => value.startsWith("'sha256-"))).toHaveLength(
      new Set(scripts).size,
    )
    expect(csp).not.toContain("'nonce-")
    expect(body).not.toMatch(/\snonce=/i)
    expect(body).not.toContain('csp-nonce')
  })

  it('hashes every script and style of a static document', async () => {
    const { render, html } = await makeFunctions({}, makeClient(makeStaticDocumentTree))
    const { reply, state } = makeReply(render, { renderMode: 'buffered' })
    state.headers['content-security-policy'] = header
    await html.call(reply)
    const body = state.sent as string
    const csp = state.headers['content-security-policy'] as string
    const scripts = inlineBodies(body, 'script').filter((b) => b !== 'globalThis.injected=1')
    expect(scripts.length).toBeGreaterThan(0)
    for (const script of scripts) expect(directive(csp, 'script-src')).toContain(sha256(script))
    expect(directive(csp, 'style-src')).toContain(sha256('.page{color:red}'))
    expect(csp).not.toContain(sha256('globalThis.injected=1'))
    expect(body).not.toMatch(/\snonce=/i)
    expect(body).not.toContain('csp-nonce')
  })

  it('never allowlists an injected nonce-less script', async () => {
    const { render, html } = await makeFunctions({}, makeClient(makeDocumentTree))
    const { reply, state } = makeReply(render, { renderMode: 'buffered' })
    state.headers['content-security-policy'] = header
    await html.call(reply)
    expect(state.sent).toContain(INJECTED)
    expect(state.headers['content-security-policy']).not.toContain(sha256('globalThis.injected=1'))
  })
})

describe('dehydrated state escaping', () => {
  // The HTML parser turns a raw NUL inside script data into U+FFFD before any script runs
  const parseLikeABrowser = (html: string) => html.replaceAll('\x00', '\uFFFD')

  async function renderBody(renderMode: 'stream' | 'buffered') {
    const { render, html } = await makeFunctions({}, makeClient(makeDocumentTree))
    const { reply, state } = makeReply(render, { renderMode })
    await html.call(reply)
    return typeof state.sent === 'string'
      ? state.sent
      : await text(state.sent as NodeJS.ReadableStream)
  }

  for (const renderMode of ['stream', 'buffered'] as const) {
    it(`keeps </script> and U+2028 inside the data script in ${renderMode} mode`, async () => {
      const body = await renderBody(renderMode)
      expect(body).not.toContain('<script>globalThis.pwned')
      expect(body).not.toContain('\u2028')
      expect(scanTags(body).filter((tag) => tag.name === 'script')).toHaveLength(
        scanTags(body.replace(INJECTED, '')).filter((tag) => tag.name === 'script').length + 1,
      )
    })
  }

  it('round-trips </script>, U+2028 and NUL exactly in buffered mode', async () => {
    const body = await renderBody('buffered')
    expect(body).not.toContain('\x00')
    expect(readDehydratedLoaderData(parseLikeABrowser(body))).toEqual({ tricky: TRICKY })
  })

  for (const csp of [undefined, "script-src 'self'"]) {
    it(`round-trips NUL in a static document ${csp ? 'with' : 'without'} a CSP`, async () => {
      const { render, html } = await makeFunctions({}, makeClient(makeStaticDocumentTree))
      const { reply, state } = makeReply(render, { renderMode: 'buffered' })
      if (csp) state.headers['content-security-policy'] = csp
      await html.call(reply)
      const body = state.sent as string
      expect(body).not.toContain('\x00')
      expect(readDehydratedLoaderData(parseLikeABrowser(body))).toEqual({ tricky: TRICKY })
    })
  }

  it('loses only the NUL in stream mode, as upstream TanStack Start does', async () => {
    const body = await renderBody('stream')
    expect(readDehydratedLoaderData(parseLikeABrowser(body))).toEqual({
      tricky: TRICKY.replace('\x00', '\uFFFD'),
    })
  })
})

describe('recovered render errors through Fastify', () => {
  async function serve() {
    const server = Fastify()
    prepareServer(server)
    const { render, html } = await makeFunctions()
    server.decorateReply('render', render)
    // An app-wide cache policy that would otherwise make every page public
    server.addHook('onSend', async (_req, reply, payload) => {
      reply.header('cache-control', 'public, max-age=60')
      reply.header('cloudflare-cdn-cache-control', 'max-age=21600')
      return payload
    })
    for (const path of ['/recovered', '/']) {
      await createRoute(
        {
          handler: (_req: FastifyRequest, reply: FastifyReply) => html.call(reply),
          errorHandler: (err: Error, _req: FastifyRequest, reply: FastifyReply) => reply.send(err),
          route: { path, routeOptions: { render: 'buffered' } },
        } as never,
        server,
        config,
      )
    }
    await server.ready()
    return server
  }

  it('overrides an app cache policy so the fallback page is never stored', async () => {
    const server = await serve()
    try {
      const res = await server.inject({ method: 'GET', url: '/recovered' })
      expect(res.statusCode).toBe(200)
      expect(res.headers['cache-control']).toBe('private, no-store')
      expect(res.headers['cloudflare-cdn-cache-control']).toBeUndefined()
    } finally {
      await server.close()
    }
  })

  it('leaves the app cache policy alone on a clean render', async () => {
    const server = await serve()
    try {
      const res = await server.inject({ method: 'GET', url: '/' })
      expect(res.statusCode).toBe(200)
      expect(res.headers['cache-control']).toBe('public, max-age=60')
    } finally {
      await server.close()
    }
  })
})

// The full pipeline @fastify/vite wires up: prepared client, one Fastify route per page, reply.html()
async function serveTree(
  routeTree: AnyRoute,
  options: {
    siblings?: Record<string, unknown>
    getRoutes?: GetRoutes
    setup?: (server: FastifyInstance) => void
    trailingSlash?: 'never' | 'always' | 'preserve'
    fastify?: FastifyServerOptions
    renderer?: RendererOptions
  } = {},
) {
  const server = Fastify(options.fastify)
  prepareServer(server)
  options.setup?.(server)
  const client = await prepareClient(
    {
      ssr: {
        createAppRouter: () => createRouter({ routeTree, trailingSlash: options.trailingSlash }),
        getRoutes: options.getRoutes ?? (() => buildRoutesFromTree(routeTree, options.siblings)),
      },
    } as never,
    server,
  )
  if (!client?.routes) throw new Error('prepareClient returned no routes')
  client._manifest = { routes: { [rootRouteId]: { scripts: [] } } }
  server.decorateReply(
    'render',
    await createRenderFunction(client, server, config, options.renderer),
  )
  server.decorateReply('html', await createHtmlFunction('', server, config, options.renderer))
  for (const route of client.routes) {
    await createRoute(
      {
        client,
        handler: createRouteHandler(),
        errorHandler: createErrorHandler(client, server, config),
        route,
      },
      server,
      config,
    )
  }
  await server.ready()
  return server
}

function makeGuardedTree() {
  const rootRoute = createRootRoute({
    component: () => createElement(Fragment, null, createElement(Outlet), createElement(Scripts)),
  })
  const page = (text: string) => () => createElement('p', null, text)
  const secret = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/secret',
    loader: () => {
      guardedLoads.push('secret')
    },
    component: page('secret-page'),
  })
  const item = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/items/$id',
    component: page('item-page'),
  })
  const open = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/open',
    component: page('open-page'),
  })
  // Its middleware rewrites the search, so the router's href differs from the request's
  const filtered = createTanStackRoute({
    getParentRoute: () => rootRoute,
    path: '/filtered',
    validateSearch: (search: Record<string, unknown>) => search as { keep?: string; drop?: string },
    search: { middlewares: [stripSearchParams(['drop'])] },
    component: page('filtered-page'),
  })
  return rootRoute.addChildren([secret, item, open, filtered])
}

const guardedLoads: string[] = []

const guard = defineSibling({
  hooks: {
    preHandler: async (_req, reply) => {
      reply.code(401).send('guarded')
    },
  },
})

const guardedSiblings = {
  './routes/secret.server.ts': { default: guard },
  './routes/items/$id.server.ts': { default: guard },
}

describe('Fastify and TanStack route agreement', () => {
  it('runs the sibling guard for the exact path', async () => {
    const server = await serveTree(makeGuardedTree(), { siblings: guardedSiblings })
    try {
      const res = await server.inject({ method: 'GET', url: '/secret' })
      expect(res.statusCode).toBe(401)
      expect(res.body).toBe('guarded')
    } finally {
      await server.close()
    }
  })

  it('redirects a case variant to the canonical path without loading or rendering it', async () => {
    guardedLoads.length = 0
    const server = await serveTree(makeGuardedTree(), { siblings: guardedSiblings })
    try {
      for (const url of ['/SECRET', '/Secret', '/SECRET?x=1']) {
        for (const method of ['GET', 'HEAD'] as const) {
          const res = await server.inject({ method, url })
          expect(res.statusCode).toBe(307)
          expect(res.headers.location).toBe(url.replace(/secret/i, 'secret'))
          expect(res.body).not.toContain('secret-page')
        }
      }
      expect(guardedLoads).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('keeps param values exactly as requested in the canonical path', async () => {
    const server = await serveTree(makeGuardedTree(), { siblings: guardedSiblings })
    try {
      const res = await server.inject({ method: 'GET', url: '/ITEMS/AbC' })
      expect(res.statusCode).toBe(307)
      expect(res.headers.location).toBe('/items/AbC')
    } finally {
      await server.close()
    }
  })

  it('runs the sibling guard for the trailing-slash form too', async () => {
    const server = await serveTree(makeGuardedTree(), { siblings: guardedSiblings })
    try {
      for (const url of ['/secret/', '/items/7/']) {
        const res = await server.inject({ method: 'GET', url })
        expect(res.statusCode).toBe(401)
        expect(res.body).toBe('guarded')
      }
    } finally {
      await server.close()
    }
  })

  it('redirects once on a path difference even when the router rewrites the search', async () => {
    const server = await serveTree(makeGuardedTree())
    try {
      const first = await server.inject({ method: 'GET', url: '/FILTERED?keep=1&drop=1' })
      expect(first.statusCode).toBe(307)
      const location = String(first.headers.location)
      expect(new URL(location, 'http://x').pathname).toBe('/filtered')
      expect(new URL(location, 'http://x').searchParams.get('keep')).toBe('1')
      const second = await server.inject({ method: 'GET', url: location })
      expect(second.statusCode).toBe(200)
      expect(second.body).toContain('filtered-page')
    } finally {
      await server.close()
    }
  })

  it('still renders unknown paths as the not-found page and other pages normally', async () => {
    const server = await serveTree(makeGuardedTree(), { siblings: guardedSiblings })
    try {
      const missing = await server.inject({ method: 'GET', url: '/nowhere' })
      expect(missing.statusCode).toBe(404)
      expect(missing.headers['content-type']).toBe('text/html; charset=utf-8')
      const open = await server.inject({ method: 'GET', url: '/open' })
      expect(open.statusCode).toBe(200)
      expect(open.body).toContain('open-page')
    } finally {
      await server.close()
    }
  })

  for (const url of ['/open', '/filtered?keep=1&drop=1']) {
    it(`fails loudly without redirecting when only the route id differs for ${url}`, async () => {
      const errors: Error[] = []
      const path = url.split('?')[0] as string
      const server = await serveTree(makeGuardedTree(), {
        getRoutes: () => [{ path, name: '/elsewhere' }],
        setup: (s) =>
          s.setErrorHandler((err: Error, _req, reply) => {
            errors.push(err)
            reply.code(500).send('failed')
          }),
      })
      try {
        const res = await server.inject({ method: 'GET', url })
        expect(res.statusCode).toBe(500)
        expect(res.headers.location).toBe(undefined)
        expect(errors[0]?.message).toContain(
          `Fastify matched route "/elsewhere" for ${url} but TanStack Router matched "${path}"`,
        )
      } finally {
        await server.close()
      }
    })
  }
})

describe('trailing slashes under every router mode', () => {
  const tagged = defineSibling({
    hooks: {
      onRequest: async (_req, reply) => {
        reply.header('x-sibling', 'ran')
      },
    },
  })
  const siblings = {
    './routes/secret.server.ts': { default: tagged },
    './routes/items/$id.server.ts': { default: tagged },
  }
  const canonicalOf = {
    never: (path: string) => path.replace(/\/$/, ''),
    always: (path: string) => (path.endsWith('/') ? path : `${path}/`),
    preserve: (path: string) => path,
  }

  for (const mode of ['never', 'always', 'preserve'] as const) {
    it(`reaches the canonical form with the sibling hook in '${mode}' mode`, async () => {
      guardedLoads.length = 0
      const server = await serveTree(makeGuardedTree(), { siblings, trailingSlash: mode })
      try {
        for (const url of ['/secret', '/secret/', '/items/7', '/items/7/']) {
          let res = await server.inject({ method: 'GET', url })
          const hops: string[] = [url]
          while (res.statusCode === 307 && hops.length < 4) {
            expect(res.headers['x-sibling']).toBe('ran')
            const next = String(res.headers.location)
            hops.push(next)
            res = await server.inject({ method: 'GET', url: next })
          }
          expect(res.statusCode).toBe(200)
          expect(res.headers['x-sibling']).toBe('ran')
          expect(hops[hops.length - 1]).toBe(canonicalOf[mode](url))
        }
      } finally {
        await server.close()
      }
    })
  }

  for (const fastify of [
    { ignoreTrailingSlash: true },
    { routerOptions: { ignoreTrailingSlash: true } },
  ]) {
    it(`registers one form when Fastify is created with ${JSON.stringify(fastify)}`, async () => {
      const server = await serveTree(makeGuardedTree(), { siblings, fastify })
      try {
        const res = await server.inject({ method: 'GET', url: '/secret/' })
        expect(res.headers['x-sibling']).toBe('ran')
      } finally {
        await server.close()
      }
    })
  }
})

describe('catch-all content negotiation', () => {
  const cases: Array<[string | undefined, 'fastify' | 'page']> = [
    ['application/json', 'fastify'],
    ['text/html;q=0, application/json', 'fastify'],
    ['application/json, text/*;q=0.5', 'page'],
    ['text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'page'],
    ['*/*', 'page'],
    [undefined, 'page'],
  ]

  for (const [accept, expected] of cases) {
    it(`answers Accept ${accept ?? '(none)'} with the ${expected} 404`, async () => {
      const server = await serveTree(makeGuardedTree())
      try {
        const res = await server.inject({
          method: 'GET',
          url: '/v1/nope',
          headers: accept === undefined ? {} : { accept },
        })
        expect(res.statusCode).toBe(404)
        if (expected === 'fastify') {
          expect(res.json()).toMatchObject({ statusCode: 404, error: 'Not Found' })
        } else {
          expect(res.headers['content-type']).toBe('text/html; charset=utf-8')
        }
      } finally {
        await server.close()
      }
    })
  }

  it('never applies to a page route', async () => {
    const server = await serveTree(makeGuardedTree())
    try {
      const res = await server.inject({
        method: 'GET',
        url: '/open',
        headers: { accept: 'application/json' },
      })
      expect(res.statusCode).toBe(200)
      expect(res.body).toContain('open-page')
    } finally {
      await server.close()
    }
  })
})

describe('CSP hashes through Fastify', () => {
  const policy = "script-src 'self' 'nonce-appnonce'"
  const bufferedIndex = {
    './routes/index.server.ts': {
      default: defineSibling({ routeOptions: { render: 'buffered' } }),
    },
  }

  async function renderWithPolicy(setPolicy?: 'onRequest' | 'onSend') {
    const server = await serveTree(makeStaticDocumentTree(), {
      siblings: bufferedIndex,
      setup: (s) => {
        if (setPolicy === 'onRequest') {
          s.addHook('onRequest', async (_req, reply) => {
            reply.header('content-security-policy', policy)
          })
        } else if (setPolicy === 'onSend') {
          s.addHook('onSend', async (_req, reply, payload) => {
            reply.header('content-security-policy', policy)
            return payload
          })
        }
      },
    })
    try {
      const res = await server.inject({ method: 'GET', url: '/' })
      const header = res.headers['content-security-policy']
      return { body: res.body, header: typeof header === 'string' ? header : undefined }
    } finally {
      await server.close()
    }
  }

  for (const hook of ['onRequest', 'onSend'] as const) {
    it(`hashes every inline script for a CSP set in ${hook}`, async () => {
      const { body, header } = await renderWithPolicy(hook)
      const scripts = inlineBodies(body, 'script').filter((b) => b !== 'globalThis.injected=1')
      expect(scripts.length).toBeGreaterThan(0)
      for (const script of scripts)
        expect(directive(header ?? '', 'script-src')).toContain(sha256(script))
      expect(header).not.toContain("'nonce-")
      expect(body).not.toMatch(/\snonce=/i)
    })
  }

  it('adds no CSP header when the app sets none', async () => {
    const { body, header } = await renderWithPolicy()
    expect(header).toBe(undefined)
    expect(body).toContain('static-content')
    expect(body).not.toMatch(/\snonce=/i)
  })

  it('rewrites the header to the same value however often the hashes apply', () => {
    const { reply, state } = makeReply((() => {}) as never)
    state.headers['content-security-policy'] =
      "script-src 'self' 'nonce-a' 'unsafe-inline'; style-src 'self'"
    reply.request.ssrCspHashes = { scripts: [sha256('a')], styles: [sha256('b')] }
    applyCollectedCspHashes(reply)
    const once = state.headers['content-security-policy']
    applyCollectedCspHashes(reply)
    expect(state.headers['content-security-policy']).toBe(once)
    expect(once).toBe(
      `script-src 'self' 'unsafe-inline' ${sha256('a')}; style-src 'self' ${sha256('b')}`,
    )
  })
})

describe('pageCache', () => {
  const passThrough: PageCache = (_request, render) => render()
  const policy = "script-src 'self' 'nonce-appnonce'; style-src 'self'"
  const css = { routes: { [rootRouteId]: { scripts: [], css: ['/a.css'] } } }

  // Renders one page through the hook and hands back the snapshot it saw
  async function snapshotOf(
    url: string,
    client = makeClient(),
    replyHeaders: Record<string, unknown> = {},
  ) {
    const pages: RenderedPage[] = []
    const { render, html } = await makeFunctions(
      {
        pageCache: async (_request, renderPage) => {
          const page = await renderPage()
          pages.push(page)
          return page
        },
      },
      client,
    )
    const { reply, state } = makeReply(render, { url, renderMode: 'buffered' })
    Object.assign(state.headers, replyHeaders)
    await html.call(reply)
    const [page] = pages
    if (!page) throw new Error('the hook rendered no page')
    return { page, reply, state }
  }

  async function serveBuffered(
    renderer: RendererOptions,
    routeTree: AnyRoute = makeRouteTree(),
    errors: unknown[] = [],
  ) {
    const server = Fastify()
    prepareServer(server)
    server.addHook('onRequest', async (_req, reply) => {
      reply.header('content-security-policy', policy)
      reply.header('link', '</app.css>; rel=preload; as=style')
    })
    server.addHook('onSend', async (_req, reply, payload) => {
      reply.header('cloudflare-cdn-cache-control', 'max-age=21600')
      return payload
    })
    const client = {
      createAppRouter: () => createRouter({ routeTree }),
      _manifest: css,
    } as unknown as TanStackClient
    const { render, html } = await makeFunctions(renderer, client)
    server.decorateReply('render', render)
    await createRoute(
      {
        handler: (_req: FastifyRequest, reply: FastifyReply) => html.call(reply),
        errorHandler: (err: Error, _req: FastifyRequest, reply: FastifyReply) => {
          errors.push(err)
          reply.send(err)
        },
        route: { path: '/$', routeOptions: { render: 'buffered' } },
      } as never,
      server,
      config,
    )
    await server.ready()
    return server
  }

  for (const url of ['/', '/go', '/gone', '/throws', '/recovered', '/deferred', '//evil.example']) {
    it(`answers ${url} the same with a pass-through hook as without one`, async () => {
      const plain = await serveBuffered({})
      const hooked = await serveBuffered({ pageCache: passThrough })
      try {
        const [before, after] = await Promise.all(
          [plain, hooked].map((server) => server.inject({ method: 'GET', url })),
        )
        const comparable = (res: typeof before) => {
          const { date: _date, ...headers } = res?.headers ?? {}
          // The dehydrated state carries a timestamp and error stacks, which differ on every render
          return {
            status: res?.statusCode,
            headers: maskHashes(headers),
            body: maskTimes(res?.body),
          }
        }
        expect(comparable(after)).toEqual(comparable(before))
      } finally {
        await Promise.all([plain.close(), hooked.close()])
      }
    })
  }

  const maskTimes = (body = '') => body.replace(/\bu:\d{13}\b/g, 'u:0')
  const maskHashes = (headers: Record<string, unknown>) =>
    JSON.parse(JSON.stringify(headers).replace(/'sha256-[^']+'/g, "'sha256'"))

  it('sends a stored snapshot as the same response, CSP hashes and link included', async () => {
    let stored: string | undefined
    let renders = 0
    const server = await serveBuffered(
      {
        pageCache: async (_request, render) => {
          if (stored === undefined) {
            renders++
            stored = JSON.stringify(await render())
          }
          return JSON.parse(stored)
        },
      },
      makeStaticDocumentTree({ headers: { 'x-page': 'yes' } }),
    )
    try {
      const first = await server.inject({ method: 'GET', url: '/' })
      const second = await server.inject({ method: 'GET', url: '/' })
      expect(renders).toBe(1)
      expect(second.statusCode).toBe(200)
      expect(second.body).toBe(first.body)
      const { date: _first, ...firstHeaders } = first.headers
      const { date: _second, ...secondHeaders } = second.headers
      expect(secondHeaders).toEqual(firstHeaders)
      expect(second.headers['x-page']).toBe('yes')
      expect(second.headers.link).toBe(
        '</app.css>; rel=preload; as=style, </a.css>; rel=preload; as=style',
      )
      const header = String(second.headers['content-security-policy'])
      const scripts = inlineBodies(second.body, 'script').filter(
        (body) => body !== 'globalThis.injected=1',
      )
      expect(scripts.length).toBeGreaterThan(0)
      for (const script of scripts)
        expect(directive(header, 'script-src')).toContain(sha256(script))
      expect(header).not.toContain("'nonce-")
    } finally {
      await server.close()
    }
  })

  it('gives a snapshot that survives a JSON round trip', async () => {
    for (const url of ['/', '/go', '/recovered']) {
      const { page } = await snapshotOf(url)
      expect(JSON.parse(JSON.stringify(page))).toEqual(page)
    }
  })

  it('marks only a plain 200 as cacheable', async () => {
    const cookies = makeClient(() => makeStaticDocumentTree({ headers: { 'set-cookie': 'a=1' } }))
    expect((await snapshotOf('/')).page.cacheable).toBe(true)
    expect((await snapshotOf('/', cookies)).page.cacheable).toBe(false)
    const redirected = (await snapshotOf('/go')).page
    expect(redirected).toMatchObject({ status: 307, headers: { location: '/' }, cacheable: false })
    expect((await snapshotOf('/gone')).page).toMatchObject({ status: 404, cacheable: false })
    expect((await snapshotOf('/throws')).page).toMatchObject({ status: 500, cacheable: false })
    expect((await snapshotOf('/recovered')).page).toMatchObject({
      status: 200,
      recoveredError: true,
      cacheable: false,
    })
  })

  it('keeps a recovered page out of caches for a request that did not render it', async () => {
    const { page } = await snapshotOf('/recovered')
    const server = await serveBuffered({ pageCache: async () => page })
    try {
      const res = await server.inject({ method: 'GET', url: '/' })
      expect(res.body).toContain('recovered-fallback')
      expect(res.headers['cache-control']).toBe('private, no-store')
      expect(res.headers['cloudflare-cdn-cache-control']).toBeUndefined()
    } finally {
      await server.close()
    }
  })

  it('renders the given url and leaves the request alone', async () => {
    const { render, html } = await makeFunctions(
      { pageCache: (_request, renderPage) => renderPage('/where?kept=1') },
      makeClient(makeTerminalTree),
    )
    const { reply, state } = makeReply(render, {
      url: '/where?kept=1&dropped=2',
      renderMode: 'buffered',
    })
    await html.call(reply)
    expect(state.sent).toContain('kept=1')
    expect(state.sent).not.toContain('dropped')
    expect(reply.request.url).toBe('/where?kept=1&dropped=2')
  })

  it('finishes a shared render after the client that started it disconnects', async () => {
    let shared: Promise<RenderedPage> | undefined
    let calls = 0
    const errors: unknown[] = []
    const pageCache: PageCache = (_request, render) => {
      calls++
      shared ??= render()
      return shared
    }
    const server = await serveBuffered({ pageCache }, makeRouteTree(), errors)
    try {
      await server.listen({ port: 0, host: '127.0.0.1' })
      const { port } = server.server.address() as AddressInfo
      const first = get({ host: '127.0.0.1', port, path: '/slow' })
      first.on('error', () => {})
      await vi.waitFor(() => expect(calls).toBe(1))
      const second = fetch(`http://127.0.0.1:${port}/slow`)
      await vi.waitFor(() => expect(calls).toBe(2))
      first.destroy()
      const res = await second
      expect(res.status).toBe(200)
      expect(await res.text()).toContain('slow-content')
      expect(errors).toEqual([])
    } finally {
      await server.close()
    }
  })

  it('still aborts a hung render at the timeout and answers 504', async () => {
    hungLoaderSignals.length = 0
    const server = await serveBuffered({ timeout: 50, pageCache: passThrough })
    try {
      const res = await server.inject({ method: 'GET', url: '/hang' })
      expect(res.statusCode).toBe(504)
      expect(hungLoaderSignals.at(-1)?.aborted).toBe(true)
    } finally {
      await server.close()
    }
  })

  it('passes a rejecting hook to the error handler', async () => {
    const server = await serveBuffered({
      pageCache: async () => {
        throw Object.assign(new Error('hook-fail'), { statusCode: 503 })
      },
    })
    try {
      expect((await server.inject({ method: 'GET', url: '/' })).statusCode).toBe(503)
    } finally {
      await server.close()
    }
  })

  it('never calls the hook for stream, full or HEAD', async () => {
    const pageCache = vi.fn(passThrough)
    const { render, html } = await makeFunctions({ pageCache })
    for (const options of [
      { renderMode: 'stream' },
      { renderMode: 'full' },
      {},
      { renderMode: 'buffered', method: 'HEAD' },
    ]) {
      const { reply, state } = makeReply(render, options)
      await html.call(reply)
      expect(state.status).toBe(200)
      if (typeof state.sent !== 'string') await text(state.sent as never)
    }
    expect(pageCache).not.toHaveBeenCalled()
  })
})
