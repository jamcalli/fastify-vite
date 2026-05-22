import { randomBytes } from 'node:crypto'
import { resolve } from 'node:path'
import Fastify from 'fastify'
import FastifyVite from '@fastify/vite'
import FastifyFormBody from '@fastify/formbody'
import FastifyCookie from '@fastify/cookie'
import FastifyHelmet from '@fastify/helmet'
import * as renderer from '@fastify/tanstack'

declare module 'fastify' {
  interface FastifyInstance {
    db: { todoList: string[] }
  }
  interface FastifyRequest {
    cspNonce?: string
  }
}

// Helmet's directive functions receive the raw response, not Fastify's reply
declare module 'node:http' {
  interface ServerResponse {
    cspNonce?: string
  }
}

const dev = process.argv.includes('--dev')

const server = Fastify({
  logger: {
    transport: { target: '@fastify/one-line-logger' },
  },
})

await server.register(FastifyCookie)
await server.register(FastifyFormBody)

server.addHook('onRequest', async (req, reply) => {
  const nonce = randomBytes(16).toString('hex')
  req.cspNonce = nonce
  reply.raw.cspNonce = nonce
})

// Streamed pages authorize inline scripts by nonce; buffered pages swap it for hashes
await server.register(FastifyHelmet, {
  contentSecurityPolicy: {
    directives: {
      // Vite HMR needs inline scripts and eval() in dev
      scriptSrc: dev
        ? ["'self'", "'unsafe-inline'", "'unsafe-eval'"]
        : ["'self'", (_req, res) => `'nonce-${res.cspNonce ?? ''}'`],
      styleSrc: ["'self'", "'unsafe-inline'"],
      connectSrc: dev ? ["'self'", 'ws:', 'wss:'] : ["'self'"],
    },
  },
})

server.decorate('db', {
  todoList: ['Do laundry', 'Respond to emails', 'Write report'],
})

server.get('/api/todo/items', () => server.db.todoList)

server.put<{ Body: string }>('/api/todo/items', (req, reply) => {
  server.db.todoList.push(req.body)
  reply.send({ ok: true })
})

server.delete<{ Body: number }>('/api/todo/items', (req, reply) => {
  server.db.todoList.splice(req.body, 1)
  reply.send({ ok: true })
})

// Cookie lets __root.server.ts prime the authenticated flag on next SSR
server.post('/api/authenticate', (_req, reply) => {
  reply.setCookie('session', '1', { path: '/', httpOnly: true, sameSite: 'lax' })
  return { ok: true }
})

server.post('/api/logout', (_req, reply) => {
  reply.clearCookie('session', { path: '/' })
  return { ok: true }
})

// Backs actions/form.tsx; invalid input goes back to the form, not to an error response (POST-redirect-GET)
server.post<{ Body: { username: string } }>('/api/admin-check', async (req, reply) => {
  if (req.body.username !== 'admin') {
    return reply.redirect('/actions/form?error=true')
  }
  reply.setCookie('session', '1', { path: '/', httpOnly: true, sameSite: 'lax' })
  return reply.redirect('/admin')
})

// Backs actions/data.tsx
let counter = 0
server.get('/api/counter', () => ({ counter: ++counter }))

// Client-side fallback for the auth flag when no server sibling primed it
server.get('/api/session', (req) => ({ authenticated: !!req.cookies.session }))

// Backs the streaming.tsx loader; slow on purpose so onShellReady fires before this resolves
server.get('/api/streaming-message', async () => {
  await new Promise((resolve) => setTimeout(resolve, 5000))
  return { message: 'Delayed by Suspense API' }
})

// Backs prefetch-target.tsx; slow on purpose
server.get('/api/slow-resource', async () => {
  await new Promise((resolve) => setTimeout(resolve, 1500))
  return { value: new Date().toISOString() }
})

// Backs cached.tsx on client-side navigation; SSR primes the same key
server.get('/api/rendered-at', () => ({ renderedAt: new Date().toISOString() }))

await server.register(FastifyVite, {
  root: resolve(import.meta.dirname, '..'),
  dev,
  renderer,
})

await server.vite.ready()
await server.listen({ port: 3005 })
