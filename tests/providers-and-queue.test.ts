import { describe, expect, it, vi } from 'vitest'
import { AsyncTranslationQueue } from '../src/engine.js'
import { batchTranslate, createFallbackProvider, customProvider, hubProvider } from '../src/providers.js'

describe('providers & async queue', () => {
  it('batches texts by item count and char budget', async () => {
    const calls: string[][] = []
    const res = await batchTranslate(['aaa', 'bbb', 'ccc', 'ddd', 'eee'], 2, 100, async (chunk) => {
      calls.push(chunk)
      return chunk.map((s) => s.toUpperCase())
    })
    expect(calls).toEqual([['aaa', 'bbb'], ['ccc', 'ddd'], ['eee']])
    expect(res).toEqual(['AAA', 'BBB', 'CCC', 'DDD', 'EEE'])
  })

  it('falls back across configured providers when the first fails', async () => {
    const failing = customProvider({
      name: 'first',
      isConfigured: () => true,
      translateBatch: async () => {
        throw new Error('rate limited')
      },
    })
    const ok = customProvider({
      name: 'second',
      isConfigured: () => true,
      translateBatch: async (req) => req.texts.map((t) => `[${req.targetLocale}] ${t}`),
    })
    const provider = createFallbackProvider([failing, ok])
    const out = await provider.translateBatch({
      texts: ['Bonjour'],
      sourceLocale: 'fr',
      targetLocale: 'en',
    })
    expect(out).toEqual(['[en] Bonjour'])
  })

  it('hubProvider sends bearer auth and preserves outer whitespace + removes em dashes', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ translations: ['Hello \u2014 world'] }),
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const provider = hubProvider({
        baseUrl: 'https://tango.ooo/',
        token: 'tgo_site_abc',
      })
      const out = await provider.translateBatch({
        texts: [' Bonjour le monde '],
        sourceLocale: 'fr',
        targetLocale: 'en',
        context: { siteName: 'Test Site' },
      })
      expect(out).toEqual([' Hello, world '])
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0][0]).toBe('https://tango.ooo/api/v1/site-connect/translate')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('AsyncTranslationQueue coalesces rapid edits and reruns once when edited mid-flight', async () => {
    const runs: Array<string | undefined> = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const queue = new AsyncTranslationQueue({
      debounceMs: 15,
      runTask: async (task) => {
        runs.push(task.sourceLocale)
        if (runs.length === 1) await firstGate
      },
    })

    queue.enqueue({ kind: 'collection', slug: 'events', id: 1, sourceLocale: 'fr' })
    queue.enqueue({ kind: 'collection', slug: 'events', id: 1, sourceLocale: 'en' })
    await new Promise((r) => setTimeout(r, 40))
    expect(runs).toEqual(['en'])

    // Edit arrives while first run is still in flight
    queue.enqueue({ kind: 'collection', slug: 'events', id: 1, sourceLocale: 'es' })
    releaseFirst()
    await new Promise((r) => setTimeout(r, 60))
    expect(runs).toEqual(['en', 'es'])
  })

  it('AsyncTranslationQueue unions changedPaths across coalesced saves', async () => {
    const captured: Array<string[] | undefined> = []
    const queue = new AsyncTranslationQueue({
      debounceMs: 20,
      runTask: async (task) => {
        captured.push(task.changedPaths)
      },
    })

    queue.enqueue({
      kind: 'global',
      slug: 'navigation',
      sourceLocale: 'en',
      changedPaths: ['headerLinks[4].label'],
    })
    queue.enqueue({
      kind: 'global',
      slug: 'navigation',
      sourceLocale: 'en',
      changedPaths: ['footerColumns[0].heading'],
    })
    await new Promise((r) => setTimeout(r, 50))
    expect(captured).toEqual([['headerLinks[4].label', 'footerColumns[0].heading']])
  })
})
