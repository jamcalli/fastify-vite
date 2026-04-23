import { createAppRouter } from '$app/create.tsx'
import { buildRoutesFromTree } from '@fastify/tanstack/build-routes'
import { routeTree } from '$app/routes.ts'

// Auto-discover `.server.{ts,tsx,js,jsx}` siblings; the plugin rewrites `/routes/` to the configured routesDirectory
const serverConfigModules = import.meta.glob('/routes/**/*.server.{ts,tsx,js,jsx}')

export { createAppRouter }

export async function getRoutes() {
  const resolved: Record<string, unknown> = {}
  await Promise.all(
    Object.entries(serverConfigModules).map(async ([key, load]) => {
      resolved[key] = await load()
    }),
  )
  return buildRoutesFromTree(routeTree, resolved)
}
