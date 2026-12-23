import { createHash } from 'node:crypto'

export interface LexicalNode {
  type?: string
  text?: string
  children?: LexicalNode[]
  root?: LexicalNode
  [key: string]: unknown
}

/**
 * Replaces U+2014 em dashes with calm punctuation.
 */
export function sanitizeNoEmDash(raw: string): string {
  return String(raw || '')
    .replace(/ \u2014 /g, ', ')
    .replace(/\u2014/g, ', ')
}

/**
 * Preserves exact leading and trailing whitespace from `original` around `translated`
 * so adjacent inline rich-text spans (e.g. `"Welcome to "` + bold `"Tango.ooo"`) never merge words.
 */
export function preserveOuterWhitespace(original: string, translated: string): string {
  if (!original) return translated
  const lead = original.match(/^\s*/)?.[0] ?? ''
  const trail = original.match(/\s*$/)?.[0] ?? ''
  const core = translated.trim()
  if (!core) return original
  return `${lead}${core}${trail}`
}

/**
 * Collects all non-whitespace Lexical text nodes inside a document (traversing `node.root` and `children`).
 */
export function lexicalTextNodes(root: unknown): LexicalNode[] {
  const nodes: LexicalNode[] = []
  const walk = (n: unknown) => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) {
      for (const item of n) walk(item)
      return
    }
    const node = n as LexicalNode
    if (node.root && typeof node.root === 'object') {
      walk(node.root)
      return
    }
    if (node.type === 'text' && typeof node.text === 'string' && node.text.trim().length > 0) {
      nodes.push(node)
      return
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child)
    }
  }
  walk(root)
  return nodes
}

/**
 * Extracts raw text strings from all non-whitespace Lexical text nodes in document order.
 */
export function collectLexicalTexts(root: unknown): string[] {
  return lexicalTextNodes(root).map((n) => String(n.text ?? ''))
}

/**
 * True when a localized value (plain string or Lexical richText tree) has no visible text.
 */
export function isEmptyLocalized(value: unknown): boolean {
  if (value == null) return true
  if (typeof value === 'string') return value.trim().length === 0
  if (typeof value === 'object' && 'root' in (value as Record<string, unknown>)) {
    return lexicalTextNodes(value).every((n) => !String(n.text ?? '').trim())
  }
  return false
}

/**
 * Deep-clones a Lexical doc and replaces every non-whitespace text node in order,
 * preserving formatting flags and outer whitespace on each span.
 */
export function withTranslatedLexical(
  root: unknown,
  translations: string[],
  options?: { stripEmDash?: boolean },
): unknown {
  const clone = JSON.parse(JSON.stringify(root)) as LexicalNode
  const nodes = lexicalTextNodes(clone)
  if (nodes.length !== translations.length) {
    throw new Error(`lexical node count ${nodes.length} != translations ${translations.length}`)
  }
  const strip = options?.stripEmDash !== false
  nodes.forEach((n, i) => {
    const orig = String(n.text ?? '')
    const raw = strip ? sanitizeNoEmDash(translations[i]) : translations[i]
    n.text = preserveOuterWhitespace(orig, raw)
  })
  return clone
}

/**
 * Replaces Lexical text nodes using a sequential generator function.
 */
export function replaceLexicalTexts(root: unknown, nextText: (original: string) => string): unknown {
  const clone = JSON.parse(JSON.stringify(root)) as LexicalNode
  const nodes = lexicalTextNodes(clone)
  for (const n of nodes) {
    n.text = nextText(String(n.text ?? ''))
  }
  return clone
}

/**
 * Stable 12-char SHA-1 signature for a list of strings.
 */
export function hashStrings(texts: string[]): string {
  return createHash('sha1').update(texts.join('\u0000')).digest('hex').slice(0, 12)
}

/**
 * Legacy-compatible hash matching Casa Tango Club's single-space join so existing
 * `{ p, t, h }` metadata entries continue to be recognized as untouched `auto`.
 */
export function hashStringsLegacy(texts: string[]): string {
  return createHash('sha1').update(texts.join(' ')).digest('hex').slice(0, 12)
}

export function hashLocalizedValue(value: unknown): string {
  if (typeof value === 'string') return hashStringsLegacy([value])
  if (value && typeof value === 'object') {
    return hashStringsLegacy(lexicalTextNodes(value).map((n) => String(n.text ?? '')))
  }
  return hashStringsLegacy([])
}

export function previewLocalizedValue(value: unknown, maxLen = 90): string {
  if (typeof value === 'string') return value.trim().slice(0, maxLen)
  if (value && typeof value === 'object') {
    return collectLexicalTexts(value).join(' ').replace(/\s+/g, ' ').trim().slice(0, maxLen)
  }
  return ''
}
