import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { hashNoncedInlineContent, rewriteCspHashes, scanTags } from './csp.ts'

const hashOf = (body: string) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`
const N = 'r4nd0m'

describe('scanTags', () => {
  it('reads names and attributes case-insensitively', () => {
    const [tag] = scanTags('<SCRIPT Nonce="a" TYPE=module async>x()</SCRIPT>')
    expect(tag?.name).toBe('script')
    expect(tag?.attrs.map((attr) => [attr.name, attr.value])).toEqual([
      ['nonce', 'a'],
      ['type', 'module'],
      ['async', undefined],
    ])
  })

  it('keeps ">" inside quoted attribute values', () => {
    const html = `<script data-x="a>b" data-y='c>d'>run()</script>`
    const [tag] = scanTags(html)
    expect(html.slice(tag?.body?.start, tag?.body?.end)).toBe('run()')
  })

  it('ignores tags inside comments', () => {
    const tags = scanTags('<!-- <script>no()</script> --><p>t</p>')
    expect(tags.map((tag) => tag.name)).toEqual(['p'])
  })

  it('treats script and style bodies as raw text', () => {
    const html = '<script>"<style>x</style>"</script><style>a::after{content:"<b>"}</style>'
    expect(scanTags(html).map((tag) => tag.name)).toEqual(['script', 'style'])
  })

  it('needs a tag boundary to close raw text', () => {
    const html = '<script>"</scripts>"</script >'
    const [tag] = scanTags(html)
    expect(html.slice(tag?.body?.start, tag?.body?.end)).toBe('"</scripts>"')
  })

  it('skips doctypes, closing tags and stray "<"', () => {
    const tags = scanTags('<!DOCTYPE html><p>1 < 2</p><br/>')
    expect(tags.map((tag) => tag.name)).toEqual(['p', 'br'])
  })
})

describe('hashNoncedInlineContent', () => {
  it('hashes nonced scripts and strips the nonce', () => {
    const { html, scriptHashes } = hashNoncedInlineContent(`<script nonce="${N}">run()</script>`, N)
    expect(html).toBe('<script>run()</script>')
    expect(scriptHashes).toEqual([hashOf('run()')])
  })

  it('never allowlists a script without the nonce', () => {
    const input = `<script nonce="${N}">ok()</script><script>evil()</script><script nonce="guess">evil()</script>`
    const { html, scriptHashes } = hashNoncedInlineContent(input, N)
    expect(scriptHashes).toEqual([hashOf('ok()')])
    expect(html).toContain('<script>evil()</script>')
    expect(html).toContain('<script nonce="guess">evil()</script>')
  })

  it('hashes nonced styles separately', () => {
    const { html, styleHashes, scriptHashes } = hashNoncedInlineContent(
      `<style nonce="${N}">a{}</style><style>b{}</style>`,
      N,
    )
    expect(html).toBe('<style>a{}</style><style>b{}</style>')
    expect(styleHashes).toEqual([hashOf('a{}')])
    expect(scriptHashes).toEqual([])
  })

  it('strips the nonce from external scripts and links without hashing them', () => {
    const { html, scriptHashes } = hashNoncedInlineContent(
      `<script nonce="${N}" src="/a.js"></script><link rel="modulepreload" href="/b.js" nonce="${N}">`,
      N,
    )
    expect(html).toBe('<script src="/a.js"></script><link rel="modulepreload" href="/b.js">')
    expect(scriptHashes).toEqual([])
  })

  it('drops the csp-nonce meta that carries the render nonce', () => {
    const { html } = hashNoncedInlineContent(
      `<head><meta property="csp-nonce" content="${N}"><title>t</title></head>`,
      N,
    )
    expect(html).toBe('<head><title>t</title></head>')
  })

  it('hashes the NUL-escaped body, which is what gets sent', () => {
    const { html, scriptHashes } = hashNoncedInlineContent(
      `<script nonce="${N}">a("\x00")</script>`,
      N,
    )
    expect(html).toBe('<script>a("\\u0000")</script>')
    expect(scriptHashes).toEqual([hashOf('a("\\u0000")')])
  })

  it('leaves NULs outside nonced scripts untouched', () => {
    const input = '\x00<p>\x00</p><script>x("\x00")</script>'
    expect(hashNoncedInlineContent(input, N).html).toBe(input)
  })

  it('dedupes identical bodies and skips empty ones', () => {
    const input = `<script nonce="${N}">x()</script><script nonce="${N}">x()</script><script nonce="${N}"></script>`
    expect(hashNoncedInlineContent(input, N).scriptHashes).toEqual([hashOf('x()')])
  })

  it('does not see a nonce attribute written inside a comment', () => {
    const input = `<!-- <script nonce="${N}">x()</script> -->`
    const { html, scriptHashes } = hashNoncedInlineContent(input, N)
    expect(html).toBe(input)
    expect(scriptHashes).toEqual([])
  })
})

describe('hashNoncedInlineContent targeted search', () => {
  it('reads single-quoted and uppercase nonced tags', () => {
    const { html, scriptHashes } = hashNoncedInlineContent(
      `<p>x</p><SCRIPT NONCE='${N}'>a()</SCRIPT><script nonce=${N}>b()</script>`,
      N,
    )
    expect(html).toBe('<p>x</p><SCRIPT>a()</SCRIPT><script>b()</script>')
    expect(scriptHashes).toEqual([hashOf('a()'), hashOf('b()')])
  })

  it('ignores the nonce inside script, style, title and textarea bodies', () => {
    const input = `<script>"<script nonce='${N}'>x()</script>"</script><title><style nonce="${N}">a{}</style></title><textarea><script nonce="${N}">y()</script></textarea>`
    const { html, scriptHashes, styleHashes } = hashNoncedInlineContent(input, N)
    expect(html).toBe(input)
    expect(scriptHashes).toEqual([])
    expect(styleHashes).toEqual([])
  })

  it('ignores the nonce in text and in an unclosed comment', () => {
    const input = `<p>${N}</p><script nonce="${N}">ok()</script>${N}<!-- <script nonce="${N}">x()</script>`
    const { html, scriptHashes } = hashNoncedInlineContent(input, N)
    expect(html).toBe(`<p>${N}</p><script>ok()</script>${N}<!-- <script nonce="${N}">x()</script>`)
    expect(scriptHashes).toEqual([hashOf('ok()')])
  })

  it('finds nonced tags after closed comments and other raw text elements', () => {
    const input = `<!-- c --><title>t</title><script>plain()</script><style nonce="${N}">a{}</style>`
    const { html, styleHashes } = hashNoncedInlineContent(input, N)
    expect(html).toBe('<!-- c --><title>t</title><script>plain()</script><style>a{}</style>')
    expect(styleHashes).toEqual([hashOf('a{}')])
  })
})

describe('rewriteCspHashes', () => {
  const scripts = [hashOf('alert(1)'), hashOf('run()')]
  const styles = [hashOf('a{}')]

  it('strips nonce tokens and appends script hashes', () => {
    const header = "default-src 'self'; script-src 'self' 'nonce-abc123'; img-src 'self'"
    expect(rewriteCspHashes(header, { scripts, styles: [] })).toBe(
      `default-src 'self'; script-src 'self' ${scripts.join(' ')}; img-src 'self'`,
    )
  })

  it('adds style hashes to a strict style-src', () => {
    const header = "style-src 'self' 'nonce-a'; script-src 'self'"
    expect(rewriteCspHashes(header, { scripts, styles })).toBe(
      `style-src 'self' ${styles[0]}; script-src 'self' ${scripts.join(' ')}`,
    )
  })

  it("leaves a directive relying on 'unsafe-inline' alone", () => {
    const header = "style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'"
    expect(rewriteCspHashes(header, { scripts, styles })).toBe(header)
  })

  it("still rewrites when a nonce had already disabled 'unsafe-inline'", () => {
    const header = "script-src 'nonce-a' 'unsafe-inline'"
    expect(rewriteCspHashes(header, { scripts, styles })).toBe(
      `script-src 'unsafe-inline' ${scripts.join(' ')}`,
    )
  })

  it('returns the header unchanged without script or style directives', () => {
    const header = "default-src 'self'; img-src data:"
    expect(rewriteCspHashes(header, { scripts, styles })).toBe(header)
  })

  it('does not duplicate hashes already present', () => {
    const header = `script-src 'self' ${scripts[0]}`
    expect(rewriteCspHashes(header, { scripts, styles })).toBe(
      `script-src 'self' ${scripts[0]} ${scripts[1]}`,
    )
  })

  it('handles empty hash lists', () => {
    const header = "script-src 'self' 'nonce-abc'"
    expect(rewriteCspHashes(header, { scripts: [], styles: [] })).toBe("script-src 'self'")
  })

  it('rewrites the -elem variants too', () => {
    const header = "script-src-elem 'self' 'nonce-a'; style-src-elem 'nonce-a'"
    expect(rewriteCspHashes(header, { scripts, styles })).toBe(
      `script-src-elem 'self' ${scripts.join(' ')}; style-src-elem ${styles[0]}`,
    )
  })

  it('rewrites duplicate script-src directives', () => {
    const header = "script-src 'nonce-a'; script-src 'self'"
    expect(rewriteCspHashes(header, { scripts: [], styles: [] })).toBe(
      "script-src; script-src 'self'",
    )
  })
})
