import { preserveOuterWhitespace, sanitizeNoEmDash } from './lexical.js'
import type { TranslateBatchRequest, TranslationProvider } from './types.js'

const DEFAULT_MAX_BATCH_ITEMS = 40
const DEFAULT_MAX_BATCH_CHARS = 7500

const LOCALE_NAMES: Record<string, string> = {
  en: 'English',
  fr: 'French',
  es: 'Spanish',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  ar: 'Arabic',
  nl: 'Dutch',
  ru: 'Russian',
  pl: 'Polish',
  tr: 'Turkish',
  ja: 'Japanese',
  ko: 'Korean',
  zh: 'Chinese',
}

export function localeDisplayName(code: string): string {
  const base = code.toLowerCase().split('-')[0]
  return LOCALE_NAMES[code.toLowerCase()] || LOCALE_NAMES[base] || code
}

/**
 * Splits `texts` into safe-sized chunks and translates sequentially, returning aligned results.
 */
export async function batchTranslate(
  texts: string[],
  maxItems: number,
  maxChars: number,
  runChunk: (chunk: string[]) => Promise<string[]>,
): Promise<string[]> {
  if (texts.length === 0) return []
  const out: string[] = []
  for (let i = 0; i < texts.length; ) {
    let chars = 0
    let end = i
    while (
      end < texts.length &&
      end - i < maxItems &&
      chars + texts[end].length <= maxChars
    ) {
      chars += texts[end].length
      end += 1
    }
    if (end === i) end = i + 1
    const chunk = texts.slice(i, end)
    const translated = await runChunk(chunk)
    if (!Array.isArray(translated) || translated.length !== chunk.length) {
      throw new Error(`translation provider returned ${translated?.length ?? 0} items, expected ${chunk.length}`)
    }
    out.push(...translated)
    i = end
  }
  return out
}

function extractJsonStringArray(rawText: string, expected: number): string[] {
  const trimmed = rawText.trim()
  const unwrapped = trimmed.startsWith('```')
    ? trimmed.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
    : trimmed
  const parsed: unknown = JSON.parse(unwrapped)
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? Object.values(parsed as Record<string, unknown>).find(Array.isArray)
      : undefined
  if (!Array.isArray(arr) || arr.length !== expected || !arr.every((x) => typeof x === 'string')) {
    throw new Error(`translator returned ${Array.isArray(arr) ? arr.length : 'no'} strings, expected ${expected}`)
  }
  return arr as string[]
}

export interface HubProviderOptions {
  baseUrl: string
  token: string
  path?: string
  timeoutMs?: number
  maxBatchItems?: number
  maxBatchChars?: number
  name?: string
}

/**
 * Connects a client site to a central translation hub (e.g. Tango.ooo `/api/v1/site-connect/translate`).
 */
export function hubProvider(options: HubProviderOptions): TranslationProvider {
  const baseUrl = (options.baseUrl || '').replace(/\/+$/, '')
  const endpointPath = options.path || '/api/v1/site-connect/translate'
  const timeoutMs = options.timeoutMs ?? 45_000
  const maxItems = options.maxBatchItems ?? DEFAULT_MAX_BATCH_ITEMS
  const maxChars = options.maxBatchChars ?? DEFAULT_MAX_BATCH_CHARS

  return {
    name: options.name || 'hub',
    isConfigured: () => Boolean(baseUrl && options.token?.trim()),
    translateBatch: async (req: TranslateBatchRequest) => {
      if (!baseUrl || !options.token?.trim()) {
        throw new Error('Translation hub provider is not configured')
      }
      return batchTranslate(req.texts, maxItems, maxChars, async (chunk) => {
        const res = await fetch(`${baseUrl}${endpointPath}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${options.token.trim()}`,
          },
          body: JSON.stringify({
            texts: chunk,
            sourceLocale: req.sourceLocale,
            targetLocale: req.targetLocale,
            ...(req.context ? { context: req.context } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 200)
          throw new Error(`translation hub HTTP ${res.status}: ${detail}`)
        }
        const data = (await res.json()) as { translations?: unknown }
        if (
          !Array.isArray(data.translations) ||
          data.translations.length !== chunk.length ||
          !data.translations.every((x) => typeof x === 'string')
        ) {
          throw new Error('translation hub returned invalid translations array')
        }
        return (data.translations as string[]).map((t, idx) =>
          preserveOuterWhitespace(chunk[idx], sanitizeNoEmDash(t)),
        )
      })
    },
  }
}

export interface OpenAICompatibleProviderOptions {
  baseUrl: string
  apiKey: string
  model: string
  timeoutMs?: number
  maxBatchItems?: number
  maxBatchChars?: number
  name?: string
}

/**
 * Translates via any OpenAI-compatible `/chat/completions` endpoint (OpenAI, xAI Grok, Groq, Ollama, etc.).
 */
export function openAICompatibleProvider(options: OpenAICompatibleProviderOptions): TranslationProvider {
  const baseUrl = (options.baseUrl || '').replace(/\/+$/, '')
  const timeoutMs = options.timeoutMs ?? 45_000
  const maxItems = options.maxBatchItems ?? DEFAULT_MAX_BATCH_ITEMS
  const maxChars = options.maxBatchChars ?? DEFAULT_MAX_BATCH_CHARS

  return {
    name: options.name || 'openai-compatible',
    isConfigured: () => Boolean(baseUrl && options.apiKey?.trim() && options.model?.trim()),
    translateBatch: async (req: TranslateBatchRequest) => {
      return batchTranslate(req.texts, maxItems, maxChars, async (chunk) => {
        const glossary = req.context?.glossary?.filter(Boolean) || []
        const systemParts = [
          `You are a faithful translator${req.context?.siteName ? ` for ${req.context.siteName}` : ''}.`,
          `Translate each string in the JSON array from ${localeDisplayName(req.sourceLocale)} to ${localeDisplayName(req.targetLocale)}.`,
          'Preserve meaning, tone, punctuation, placeholders, and leading/trailing spaces on every string.',
          'Never invent, add, or remove any fact.',
          'Never use the em dash character (U+2014); use a comma, colon, or hyphen instead.',
          ...(glossary.length > 0
            ? [`Keep these proper nouns and domain terms unchanged: ${glossary.join(', ')}.`]
            : []),
          ...(req.context?.instructions ? [req.context.instructions] : []),
          `Return ONLY a JSON object {"translations": [...]} containing exactly ${chunk.length} strings in the same order.`,
        ]

        const res = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${options.apiKey.trim()}`,
          },
          body: JSON.stringify({
            model: options.model,
            temperature: 0.1,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemParts.join(' ') },
              { role: 'user', content: JSON.stringify(chunk) },
            ],
          }),
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 200)
          throw new Error(`openai-compatible translator HTTP ${res.status}: ${detail}`)
        }
        const data = (await res.json()) as { choices?: { message?: { content?: string } }[] }
        const content = data.choices?.[0]?.message?.content
        if (!content) throw new Error('openai-compatible translator returned empty content')
        const arr = extractJsonStringArray(content, chunk.length)
        return arr.map((t, idx) => preserveOuterWhitespace(chunk[idx], sanitizeNoEmDash(t)))
      })
    },
  }
}

export interface LibreTranslateProviderOptions {
  baseUrl: string
  apiKey?: string
  timeoutMs?: number
  maxBatchItems?: number
  maxBatchChars?: number
}

/**
 * Translates via a self-hosted LibreTranslate instance (`POST /translate`).
 */
export function libreTranslateProvider(options: LibreTranslateProviderOptions): TranslationProvider {
  const baseUrl = (options.baseUrl || '').replace(/\/+$/, '')
  const timeoutMs = options.timeoutMs ?? 60_000
  const maxItems = options.maxBatchItems ?? DEFAULT_MAX_BATCH_ITEMS
  const maxChars = options.maxBatchChars ?? DEFAULT_MAX_BATCH_CHARS

  return {
    name: 'libretranslate',
    isConfigured: () => Boolean(baseUrl),
    translateBatch: async (req: TranslateBatchRequest) => {
      return batchTranslate(req.texts, maxItems, maxChars, async (chunk) => {
        const res = await fetch(`${baseUrl}/translate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            q: chunk,
            source: req.sourceLocale,
            target: req.targetLocale,
            format: 'text',
            ...(options.apiKey ? { api_key: options.apiKey } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        })
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).slice(0, 200)
          throw new Error(`libretranslate HTTP ${res.status}: ${detail}`)
        }
        const data = (await res.json()) as { translatedText?: string | string[] }
        const arr = Array.isArray(data.translatedText)
          ? data.translatedText
          : typeof data.translatedText === 'string'
            ? [data.translatedText]
            : []
        if (arr.length !== chunk.length) {
          throw new Error(`libretranslate returned ${arr.length} items, expected ${chunk.length}`)
        }
        return arr.map((t, idx) =>
          preserveOuterWhitespace(chunk[idx], sanitizeNoEmDash(String(t ?? ''))),
        )
      })
    },
  }
}

export function customProvider(options: TranslationProvider): TranslationProvider {
  return options
}

/**
 * Tries each configured provider in order until one succeeds.
 */
export function createFallbackProvider(providers: TranslationProvider[]): TranslationProvider {
  const valid = providers.filter(Boolean)
  return {
    name: valid.map((p) => p.name).join('->') || 'fallback',
    isConfigured: () => valid.some((p) => p.isConfigured()),
    translateBatch: async (req: TranslateBatchRequest) => {
      const configured = valid.filter((p) => p.isConfigured())
      if (configured.length === 0) {
        throw new Error('No translation provider is configured')
      }
      let lastErr: unknown
      for (const p of configured) {
        try {
          return await p.translateBatch(req)
        } catch (err) {
          lastErr = err
        }
      }
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr))
    },
  }
}
