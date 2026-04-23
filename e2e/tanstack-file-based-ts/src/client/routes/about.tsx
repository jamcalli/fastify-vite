import { createElement } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import './about.css'
import styles from './about.module.css'

export const Route = createFileRoute('/about')({
  head: () => ({
    meta: [{ title: 'About' }],
  }),
  component: function About() {
    return createElement(
      'section',
      { className: `about-plain ${styles.aboutModule}` },
      createElement('h1', null, 'About'),
      createElement('p', null, 'File-based example for @fastify/tanstack.'),
    )
  },
})
