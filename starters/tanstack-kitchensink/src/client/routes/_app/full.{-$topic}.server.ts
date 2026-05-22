import { defineSibling } from '@fastify/tanstack/sibling'

// 'full' waits for the whole tree before sending; no shell flush, no CSP rewrite
export default defineSibling({ routeOptions: { render: 'full' } })
