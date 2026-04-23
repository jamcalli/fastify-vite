import test from 'node:test'
import assert from 'node:assert'
import { resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { makeBuildTest, makeIndexTest } from '../../test-factories.mjs'
import { main } from './server.ts'

const viteConfigLocation = resolve(import.meta.dirname, '..')

const PLAIN_RULE = /\.about-plain\s*\{\s*color:\s*(rebeccapurple|#639)/
const MODULE_RULE = /\._?aboutModule\w*\s*\{\s*border-color:\s*tomato/

function stylesheetHrefs(html: string): string[] {
  return [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"[^>]*>/g)].map((m) => m[1]!)
}

test('tanstack-file-based-ts', async (t) => {
  await t.test('build production bundle', makeBuildTest({ cwd: viteConfigLocation }))
  await t.test('render index page in production', makeIndexTest({ main, dev: false }))
  await t.test('production links route CSS from the manifest', async (t) => {
    const server = await main(false)
    t.after(() => server.close())
    const about = await server.inject({ method: 'GET', url: '/about' })
    assert.strictEqual(about.statusCode, 200)
    const aboutHrefs = stylesheetHrefs(about.body)
    const index = await server.inject({ method: 'GET', url: '/' })
    assert.strictEqual(index.statusCode, 200)
    assert.match(index.body, /<h1>/)
    const indexHrefs = stylesheetHrefs(index.body)
    assert.ok(
      aboutHrefs.some((href) => !indexHrefs.includes(href)),
      `expected a route-only stylesheet, got ${aboutHrefs.join(', ')}`,
    )
    let css = ''
    for (const href of aboutHrefs) {
      const response = await server.inject({ method: 'GET', url: href })
      assert.strictEqual(response.statusCode, 200)
      assert.match(String(response.headers['content-type']), /^text\/css/)
      css += response.body
    }
    assert.match(css, PLAIN_RULE)
    assert.match(css, MODULE_RULE)
  })
  await t.test('render index page in development', makeIndexTest({ main, dev: true }))

  await t.test('development serves route CSS through the dev styles link', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({ method: 'GET', url: '/about' })
    assert.strictEqual(response.statusCode, 200)
    const link = response.body.match(
      /<link rel="stylesheet" href="(\/@fastify-tanstack\/dev-styles\.css\?routes=[^"]+)" data-tanstack-router-dev-styles="true"/,
    )
    assert.ok(link, 'dev styles link missing')
    const css = await server.inject({ method: 'GET', url: link[1]! })
    assert.strictEqual(css.statusCode, 200)
    assert.match(String(css.headers['content-type']), /^text\/css/)
    assert.match(css.body, PLAIN_RULE)
    assert.match(css.body, MODULE_RULE)
    await setTimeout(3000)
  })

  await t.test('_auth preHandler redirects without session cookie', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({ method: 'GET', url: '/dashboard' })
    assert.strictEqual(response.statusCode, 302)
    assert.strictEqual(response.headers.location, '/login?redirect=%2Fdashboard')
    await setTimeout(3000)
  })

  await t.test('_auth preHandler allows with session cookie', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({
      method: 'GET',
      url: '/dashboard',
      headers: { cookie: 'session=demo' },
    })
    assert.strictEqual(response.statusCode, 200)
    assert.strictEqual(response.headers['x-auth-prehandler'], 'ran')
    await setTimeout(3000)
  })

  await t.test('root hooks cascade to all routes', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({ method: 'GET', url: '/about' })
    assert.strictEqual(response.statusCode, 200)
    assert.strictEqual(response.headers['x-powered-by'], '@fastify/tanstack')
    assert.strictEqual(response.headers['x-frame-options'], 'DENY')
    assert.strictEqual(response.headers['x-root-prehandler'], 'ran')
    await setTimeout(3000)
  })

  await t.test('posts loader hits primed cache', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({ method: 'GET', url: '/posts/1' })
    assert.strictEqual(response.statusCode, 200)
    assert.match(response.body, /Post 1/)
    assert.match(response.body, /Lorem ipsum/)
    assert.match(response.body, /Loaded at:.*\d{4}-\d{2}-\d{2}T/)
    await setTimeout(3000)
  })

  await t.test('dashboard renders ssr-populated session from router context', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({
      method: 'GET',
      url: '/dashboard',
      headers: { cookie: 'session=alice' },
    })
    assert.strictEqual(response.statusCode, 200)
    assert.match(response.body, /Welcome, alice/)
    await setTimeout(3000)
  })

  await t.test('route-level preHandler runs alongside cascaded hooks', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({
      method: 'GET',
      url: '/dashboard',
      headers: { cookie: 'session=demo' },
    })
    assert.strictEqual(response.statusCode, 200)
    assert.strictEqual(response.headers['x-dashboard-prehandler'], 'ran')
    assert.strictEqual(response.headers['x-auth-prehandler'], 'ran')
    assert.strictEqual(response.headers['x-root-prehandler'], 'ran')
    await setTimeout(3000)
  })

  await t.test('unmatched route renders notFoundComponent with 404 status', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({ method: 'GET', url: '/does-not-exist' })
    assert.strictEqual(response.statusCode, 404)
    assert.match(response.body, /404 - Not Found/)
    await setTimeout(3000)
  })

  await t.test('POST /api/login sets session cookie and redirects to dashboard', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({
      method: 'POST',
      url: '/api/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: '',
    })
    assert.strictEqual(response.statusCode, 302)
    assert.strictEqual(response.headers.location, '/dashboard')
    const setCookie = String(response.headers['set-cookie'])
    assert.match(setCookie, /session=demo/)
    assert.match(setCookie, /HttpOnly/i)
    assert.match(setCookie, /SameSite=Lax/i)
    await setTimeout(3000)
  })

  await t.test('GET /api/get-session returns null without cookie', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({ method: 'GET', url: '/api/get-session' })
    assert.strictEqual(response.statusCode, 200)
    assert.strictEqual(response.body, 'null')
    await setTimeout(3000)
  })

  await t.test('GET /api/get-session returns user with cookie', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({
      method: 'GET',
      url: '/api/get-session',
      headers: { cookie: 'session=alice' },
    })
    assert.strictEqual(response.statusCode, 200)
    assert.deepStrictEqual(JSON.parse(response.body), { user: 'alice' })
    await setTimeout(3000)
  })

  await t.test('POST /api/login uses submitted username as the session cookie', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({
      method: 'POST',
      url: '/api/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'username=alice',
    })
    assert.strictEqual(response.statusCode, 302)
    assert.match(String(response.headers['set-cookie']), /session=alice/)
    await setTimeout(3000)
  })

  await t.test('POST /api/login honors safe redirect target from form body', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({
      method: 'POST',
      url: '/api/login',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'username=alice&redirect=%2Fposts%2F1',
    })
    assert.strictEqual(response.statusCode, 302)
    assert.strictEqual(response.headers.location, '/posts/1')
    await setTimeout(3000)
  })

  await t.test(
    'POST /api/login rejects protocol-relative and backslash redirect targets',
    async (t) => {
      const server = await main(true)
      t.after(() => server.close())
      for (const redirect of ['%2F%2Fevil.com', '%2F%5Cevil.com']) {
        const response = await server.inject({
          method: 'POST',
          url: '/api/login',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          payload: `username=alice&redirect=${redirect}`,
        })
        assert.strictEqual(response.statusCode, 302)
        assert.strictEqual(response.headers.location, '/dashboard')
      }
      await setTimeout(3000)
    },
  )

  await t.test('POST /api/logout clears session cookie and redirects to login', async (t) => {
    const server = await main(true)
    t.after(() => server.close())
    const response = await server.inject({
      method: 'POST',
      url: '/api/logout',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: 'session=demo',
      },
      payload: '',
    })
    assert.strictEqual(response.statusCode, 302)
    assert.strictEqual(response.headers.location, '/login')
    const setCookie = String(response.headers['set-cookie'])
    assert.match(setCookie, /session=;/)
    assert.match(setCookie, /Expires=|Max-Age=/i)
    await setTimeout(3000)
  })
})
