import { primeQuery } from '@fastify/tanstack/prime-query'
import { defineSibling } from '@fastify/tanstack/sibling'
import { todoListQueryKey } from '../../lib/todo.ts'

export default defineSibling({
  hooks: {
    preHandler: async (req) => {
      primeQuery(req, { queryKey: todoListQueryKey }, req.server.db.todoList)
    },
  },
})
