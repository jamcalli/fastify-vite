import { primeQuery } from '@fastify/tanstack/prime-query'
import { defineSibling } from '@fastify/tanstack/sibling'
import { loadPost, postQueryOptions } from '../../services/posts.ts'

export default defineSibling<{ Params: { id: string } }>({
  hooks: {
    preHandler: async (req) => {
      const post = await loadPost(req.params.id)
      primeQuery(req, postQueryOptions(req.params.id), post)
    },
  },
})
