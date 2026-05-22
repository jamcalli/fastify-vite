import { defineSibling } from '@fastify/tanstack/sibling'

// 'stream' (the default) flushes on onShellReady; Suspense content follows in the same stream
export default defineSibling({ routeOptions: { render: 'stream' } })
