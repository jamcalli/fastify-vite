import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type Connect, type Plugin, type ViteDevServer } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import { DEV_STYLES_PATH } from '../dev-manifest.ts'
import viteFastifyTanstackPlugin from './index.ts'

type ConfigureServer = (server: ViteDevServer) => void

async function startDevStyles(root: string) {
  const server = await createServer({
    root,
    configFile: false,
    logLevel: 'silent',
    server: { middlewareMode: true, ws: false },
  })
  const plugin = viteFastifyTanstackPlugin().find(
    (p) => p.name === 'vite-plugin-tanstack-fastify',
  ) as Plugin
  let middleware: Connect.NextHandleFunction | undefined
  const capture = Object.create(server, {
    middlewares: { value: { use: (fn: Connect.NextHandleFunction) => (middleware = fn) } },
  }) as ViteDevServer
  ;(plugin.configureServer as ConfigureServer)(capture)
  const request = (routeIds: string) =>
    new Promise<{ body: string; headers: Record<string, string> }>((resolve, reject) => {
      const headers: Record<string, string> = {}
      const req = { url: `${DEV_STYLES_PATH}?routes=${encodeURIComponent(routeIds)}` }
      const res = {
        setHeader: (name: string, value: string) => {
          headers[name.toLowerCase()] = value
        },
        end: (body: string) => resolve({ body, headers }),
      }
      middleware!(req as never, res as never, () => reject(new Error('fell through')))
    })
  return { server, request }
}

describe('dev styles middleware', () => {
  let root: string | undefined
  let server: ViteDevServer | undefined

  afterEach(async () => {
    await server?.close()
    if (root) {
      await rm(root, { recursive: true, force: true })
    }
    globalThis.TSS_ROUTES_MANIFEST = undefined as never
  })

  it('serves plain and CSS modules styles for the requested routes in import order', async () => {
    root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-dev-styles-'))
    await writeFile(join(root, 'plain.css'), '.plain { color: red; }')
    await writeFile(join(root, 'card.module.css'), '.card { color: blue; }')
    await writeFile(
      join(root, 'route.ts'),
      "import './plain.css'\nimport styles from './card.module.css'\nexport const card = styles.card\n",
    )
    globalThis.TSS_ROUTES_MANIFEST = { '/': { filePath: join(root, 'route.ts') } }
    const devStyles = await startDevStyles(root)
    server = devStyles.server

    const { body, headers } = await devStyles.request('/')
    expect(headers['content-type']).toBe('text/css')
    expect(body).toContain('.plain')
    expect(body).toMatch(/\.\S*card\S* \{\s*color: blue;/)
    expect(body.indexOf('.plain')).toBeLessThan(body.indexOf('color: blue'))
  })

  it('serves an empty stylesheet for unknown route ids', async () => {
    root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-dev-styles-'))
    globalThis.TSS_ROUTES_MANIFEST = {}
    const devStyles = await startDevStyles(root)
    server = devStyles.server

    const { body } = await devStyles.request('/missing')
    expect(body).toBe('')
  })
})
