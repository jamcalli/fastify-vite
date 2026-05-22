import { primeQuery } from '@fastify/tanstack/prime-query'
import { defineSibling } from '@fastify/tanstack/sibling'
import { todoListQueryKey } from '../lib/todo.ts'

// Scoped to the _app subtree; primes for every route under it
export default defineSibling({
  cascadeHooks: true,
  hooks: {
    preHandler: async (req) => {
      primeQuery(req, { queryKey: todoListQueryKey }, req.server.db.todoList)
    },
  },
})
