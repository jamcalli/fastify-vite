import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import { tanstackRouter } from './router-plugin.ts'

describe('tanstackRouter', () => {
  it('exposes routesDirectory for sibling discovery', () => {
    const marker = tanstackRouter({ routesDirectory: './src/routes' }).find(
      (p) => p.name === 'fastify-tanstack:router-config',
    )
    expect(marker?.api).toEqual({ routesDirectory: './src/routes' })
    const defaulted = tanstackRouter().find((p) => p.name === 'fastify-tanstack:router-config')
    expect(defaulted?.api).toEqual({ routesDirectory: './routes' })
  })
})

describe('route module hot boundaries', () => {
  let root: string | undefined
  let server: ViteDevServer | undefined

  afterEach(async () => {
    await server?.close()
    if (root) {
      await rm(root, { recursive: true, force: true })
    }
  })

  it.each([true, false])(
    'stay client only with autoCodeSplitting %s',
    async (autoCodeSplitting) => {
      root = await mkdtemp(join(tmpdir(), 'fastify-tanstack-route-hmr-'))
      await symlink(join(import.meta.dirname, '..', 'node_modules'), join(root, 'node_modules'))
      await mkdir(join(root, 'routes'))
      await writeFile(
        join(root, 'routes', '__root.ts'),
        "import { createRootRoute } from '@tanstack/react-router'\nexport const Route = createRootRoute()\n",
      )
      await writeFile(
        join(root, 'routes', 'index.ts'),
        "import { createFileRoute } from '@tanstack/react-router'\nexport const Route = createFileRoute('/')({ component: () => null })\n",
      )
      server = await createServer({
        root,
        configFile: false,
        logLevel: 'silent',
        server: { middlewareMode: true, ws: false },
        plugins: [tanstackRouter({ autoCodeSplitting })],
      })
      const routeFile = join(root, 'routes', 'index.ts')

      const ssr = await server.environments.ssr.transformRequest(routeFile)
      expect(ssr?.code).toContain('tsr-route-id')
      expect(ssr?.code).not.toMatch(/import(\.meta|_meta__)\.hot/)
      const ssrModule = await server.environments.ssr.moduleGraph.getModuleByUrl(routeFile)
      expect(ssrModule?.isSelfAccepting).not.toBe(true)

      const client = await server.environments.client.transformRequest(routeFile)
      expect(client?.code).toContain('import.meta.hot.accept(')
      const clientModule = await server.environments.client.moduleGraph.getModuleByUrl(routeFile)
      expect(clientModule?.isSelfAccepting).toBe(true)
    },
  )
})
