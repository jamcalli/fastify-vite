import { createHash } from 'node:crypto'

interface Attribute {
  name: string
  value: string | undefined
  // Span includes the leading whitespace so removal leaves a clean tag
  start: number
  end: number
}

export interface Tag {
  name: string
  start: number
  end: number
  attrs: Attribute[]
  body?: { start: number; end: number }
}

const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title'])

function isWhitespace(char: string | undefined) {
  return char === ' ' || char === '\n' || char === '\t' || char === '\r' || char === '\f'
}

function isAsciiAlpha(char: string | undefined) {
  if (char === undefined) return false
  const code = char.charCodeAt(0) | 0x20
  return code >= 97 && code <= 122
}

function readAttributes(html: string, from: number): { attrs: Attribute[]; end: number } {
  const attrs: Attribute[] = []
  let i = from
  while (i < html.length) {
    const attrStart = i
    while (isWhitespace(html[i]) || html[i] === '/') i++
    if (i >= html.length) break
    if (html[i] === '>') return { attrs, end: i + 1 }
    const nameStart = i
    // The first character may be '=' per the HTML attribute-name state
    i++
    while (i < html.length && !isWhitespace(html[i]) && !'/>='.includes(html[i] as string)) i++
    const name = html.slice(nameStart, i).toLowerCase()
    let j = i
    while (isWhitespace(html[j])) j++
    let value: string | undefined
    if (html[j] === '=') {
      j++
      while (isWhitespace(html[j])) j++
      const quote = html[j]
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, j + 1)
        const valueEnd = close === -1 ? html.length : close
        value = html.slice(j + 1, valueEnd)
        i = valueEnd + 1
      } else {
        const valueStart = j
        while (j < html.length && !isWhitespace(html[j]) && html[j] !== '>') j++
        value = html.slice(valueStart, j)
        i = j
      }
    }
    attrs.push({ name, value, start: attrStart, end: i })
  }
  return { attrs, end: html.length }
}

function findRawTextEnd(html: string, name: string, from: number): number {
  let at = html.indexOf('</', from)
  while (at !== -1) {
    const after = at + 2 + name.length
    const next = html[after]
    const boundary = next === undefined || next === '/' || next === '>' || isWhitespace(next)
    if (boundary && html.slice(at + 2, after).toLowerCase() === name) return at
    at = html.indexOf('</', at + 2)
  }
  return html.length
}

// Reads the start tag opening at `lt`, plus its body when the element is raw text
function readTag(html: string, lt: number): Tag {
  let nameEnd = lt + 1
  while (
    nameEnd < html.length &&
    !isWhitespace(html[nameEnd]) &&
    !'/>'.includes(html[nameEnd] as string)
  ) {
    nameEnd++
  }
  const name = html.slice(lt + 1, nameEnd).toLowerCase()
  const { attrs, end } = readAttributes(html, nameEnd)
  const tag: Tag = { name, start: lt, end, attrs }
  if (RAW_TEXT.has(name)) tag.body = { start: end, end: findRawTextEnd(html, name, end) }
  return tag
}

// Linear tokenizer: comments, doctypes and raw text bodies are skipped, so markup inside them never reads as a tag
export function scanTags(html: string): Tag[] {
  const tags: Tag[] = []
  let i = 0
  while (i < html.length) {
    const lt = html.indexOf('<', i)
    if (lt === -1) break
    if (html.startsWith('<!--', lt)) {
      const close = html.indexOf('-->', lt + 4)
      i = close === -1 ? html.length : close + 3
      continue
    }
    const next = html[lt + 1]
    if (next === '!' || next === '?' || next === '/') {
      const close = html.indexOf('>', lt + 2)
      i = close === -1 ? html.length : close + 1
      continue
    }
    if (!isAsciiAlpha(next)) {
      i = lt + 1
      continue
    }
    const tag = readTag(html, lt)
    tags.push(tag)
    i = tag.body?.end ?? tag.end
  }
  return tags
}

// Constructs whose contents the HTML tokenizer never reads as markup
const OPAQUE_START = /<!--|<(script|style|textarea|title)(?=[\t\n\f\r />])/gi

// Invariant: the nonce is fresh per render, so it occurs only where the renderer wrote it unless the page echoes the nonce itself
function findNoncedTags(html: string, nonce: string): Tag[] {
  const tags: Tag[] = []
  // Everything before `safe` has been tokenized; `safe` itself sits outside comments and raw text bodies
  let safe = 0
  let at = html.indexOf(nonce)
  while (at !== -1) {
    let tag: Tag | undefined
    OPAQUE_START.lastIndex = safe
    for (let m = OPAQUE_START.exec(html); m !== null && m.index < at; m = OPAQUE_START.exec(html)) {
      if (m[1] === undefined) {
        const close = html.indexOf('-->', m.index + 4)
        safe = close === -1 ? html.length : close + 3
      } else {
        const opener = readTag(html, m.index)
        if (at < opener.end) {
          tag = opener
          break
        }
        safe = opener.body?.end ?? opener.end
      }
      OPAQUE_START.lastIndex = safe
    }
    if (!tag && safe <= at) {
      const lt = html.lastIndexOf('<', at)
      if (lt >= safe && isAsciiAlpha(html[lt + 1])) {
        const candidate = readTag(html, lt)
        if (at < candidate.end) tag = candidate
      }
    }
    if (tag) {
      tags.push(tag)
      safe = tag.body?.end ?? tag.end
      at = html.indexOf(nonce, safe)
    } else {
      at = html.indexOf(nonce, Math.max(safe, at + nonce.length))
    }
  }
  return tags
}

export interface NoncedHtml {
  html: string
  scriptHashes: string[]
  styleHashes: string[]
}

function attrValue(tag: Tag, name: string) {
  return tag.attrs.find((attr) => attr.name === name)?.value
}

// HTML parsing replaces raw NULs with U+FFFD, which breaks hashes and hydrated data
function escapeNuls(body: string) {
  return body.split('\x00').join('\\u0000')
}

function hashOf(body: string) {
  return `'sha256-${createHash('sha256').update(body).digest('base64')}'`
}

// Only markup carrying the render nonce is hashed, so injected nonce-less scripts are never allowlisted
export function hashNoncedInlineContent(html: string, nonce: string): NoncedHtml {
  const scriptHashes = new Set<string>()
  const styleHashes = new Set<string>()
  let out = ''
  let cursor = 0
  for (const tag of findNoncedTags(html, nonce)) {
    // HeadContent publishes the nonce for client-inserted scripts; this one dies with the render
    if (tag.name === 'meta' && attrValue(tag, 'property') === 'csp-nonce') {
      if (attrValue(tag, 'content') === nonce) {
        out += html.slice(cursor, tag.start)
        cursor = tag.end
      }
      continue
    }
    const nonceAttr = tag.attrs.find((attr) => attr.name === 'nonce')
    if (nonceAttr?.value !== nonce) continue
    out += html.slice(cursor, nonceAttr.start) + html.slice(nonceAttr.end, tag.end)
    cursor = tag.end
    if (!tag.body || tag.body.start === tag.body.end) continue
    const body = html.slice(tag.body.start, tag.body.end)
    if (tag.name === 'script' && !tag.attrs.some((attr) => attr.name === 'src')) {
      const sanitized = escapeNuls(body)
      scriptHashes.add(hashOf(sanitized))
      out += sanitized
      cursor = tag.body.end
    } else if (tag.name === 'style') {
      styleHashes.add(hashOf(body))
    }
  }
  return {
    html: out + html.slice(cursor),
    scriptHashes: [...scriptHashes],
    styleHashes: [...styleHashes],
  }
}

const SCRIPT_DIRECTIVES = new Set(['script-src', 'script-src-elem'])
const STYLE_DIRECTIVES = new Set(['style-src', 'style-src-elem'])

function isSourceExpression(value: string) {
  const lower = value.toLowerCase()
  return lower.startsWith("'nonce-") || lower.startsWith("'sha")
}

function rewriteDirective(name: string, values: string[], hashes: string[]): string {
  const lowerValues = values.map((value) => value.toLowerCase())
  // Adding a hash would revoke 'unsafe-inline' that no nonce or hash had already disabled
  if (lowerValues.includes("'unsafe-inline'") && !lowerValues.some(isSourceExpression)) {
    return [name, ...values].join(' ')
  }
  const kept = values.filter((value) => !value.toLowerCase().startsWith("'nonce-"))
  return [name, ...kept, ...hashes.filter((hash) => !kept.includes(hash))].join(' ')
}

// Nonces prove nothing once a shared cache replays the response; hashes still do
export function rewriteCspHashes(
  header: string,
  hashes: { scripts: string[]; styles: string[] },
): string {
  let found = false
  const rewritten = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((directive) => {
      const [name = '', ...values] = directive.split(/\s+/)
      const lower = name.toLowerCase()
      // Only explicit script/style directives; default-src would widen other fetch types
      const own = SCRIPT_DIRECTIVES.has(lower)
        ? hashes.scripts
        : STYLE_DIRECTIVES.has(lower)
          ? hashes.styles
          : undefined
      if (!own) return directive
      found = true
      return rewriteDirective(name, values, own)
    })
    .join('; ')
  return found ? rewritten : header
}
