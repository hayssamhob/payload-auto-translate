import type { Endpoint, PayloadRequest } from 'payload'
import {
  buildTranslationReport,
  translateEntity,
  type AutoTranslateRuntime,
} from './engine.js'
import { classifyDocumentTranslations } from './planner.js'

const MAX_BATCH_SIZE = 15

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    },
  })
}

async function isAuthorized(req: PayloadRequest, runtime: AutoTranslateRuntime): Promise<boolean> {
  try {
    return Boolean(await runtime.options.accessCheck(req))
  } catch {
    return false
  }
}

export function buildAutoTranslateEndpoints(runtime: AutoTranslateRuntime): Endpoint[] {
  const base = runtime.options.apiBasePath.replace(/\/+$/, '')

  return [
    {
      path: `${base}/report`,
      method: 'get',
      handler: async (req) => {
        if (!(await isAuthorized(req, runtime))) {
          return jsonResponse({ error: 'Unauthorized' }, 401)
        }
        try {
          const url = new URL(req.url || 'http://localhost', 'http://localhost')
          const slug = url.searchParams.get('slug')?.trim() || undefined
          const page = Number(url.searchParams.get('page') || 1)
          const limit = url.searchParams.get('limit')
            ? Number(url.searchParams.get('limit'))
            : undefined
          const report = await buildTranslationReport({
            payload: req.payload,
            runtime,
            slug,
            page,
            limit,
          })
          return jsonResponse(report)
        } catch (err) {
          return jsonResponse(
            { error: err instanceof Error ? err.message : 'Failed to build translation report' },
            500,
          )
        }
      },
    },
    {
      path: `${base}/run`,
      method: 'post',
      handler: async (req) => {
        if (!(await isAuthorized(req, runtime))) {
          return jsonResponse({ error: 'Unauthorized' }, 401)
        }
        if (!runtime.options.provider.isConfigured()) {
          return jsonResponse({ error: 'Translation provider is not configured' }, 503)
        }
        try {
          const body = (await req.json?.()) as {
            kind?: 'collection' | 'global'
            slug?: string
            id?: string | number
            sourceLocale?: string
            force?: boolean
          }
          if (!body?.kind || !body?.slug) {
            return jsonResponse({ error: 'Invalid parameters' }, 400)
          }
          if (body.kind === 'collection' && body.id == null) {
            return jsonResponse({ error: 'Missing document id' }, 400)
          }
          const entity = runtime.entityMap.get(`${body.kind}:${body.slug}`)
          if (!entity) {
            return jsonResponse({ error: `Unknown target: ${body.kind}:${body.slug}` }, 404)
          }
          const result = await translateEntity({
            payload: req.payload,
            options: runtime.options,
            entity,
            id: body.id,
            sourceLocale: body.sourceLocale,
            force: body.force === true,
          })
          return jsonResponse({
            ok: true,
            translated: result.fieldsTranslated,
            targetLocales: result.targetLocales,
          })
        } catch (err) {
          return jsonResponse(
            { error: err instanceof Error ? err.message : 'Translation failed' },
            500,
          )
        }
      },
    },
    {
      path: `${base}/run-batch`,
      method: 'post',
      handler: async (req) => {
        if (!(await isAuthorized(req, runtime))) {
          return jsonResponse({ error: 'Unauthorized' }, 401)
        }
        if (!runtime.options.provider.isConfigured()) {
          return jsonResponse({ error: 'Translation provider is not configured' }, 503)
        }
        try {
          const body = (await req.json?.()) as {
            kind?: 'collection' | 'global'
            slug?: string
            batchSize?: number
            limit?: number
          }
          if (!body?.kind || !body?.slug) {
            return jsonResponse({ error: 'Invalid parameters' }, 400)
          }
          const entity = runtime.entityMap.get(`${body.kind}:${body.slug}`)
          if (!entity) {
            return jsonResponse({ error: `Unknown target: ${body.kind}:${body.slug}` }, 404)
          }

          if (entity.kind === 'global') {
            const result = await translateEntity({
              payload: req.payload,
              options: runtime.options,
              entity,
            })
            return jsonResponse({
              ok: true,
              processed: 1,
              translatedFields: result.fieldsTranslated,
              remaining: 0,
            })
          }

          const batchSize = Math.min(MAX_BATCH_SIZE, Math.max(1, Number(body.batchSize) || 5))
          const scanLimit = Math.min(200, Math.max(batchSize, Number(body.limit) || runtime.options.reportLimitPerCollection))
          const found = await req.payload.find({
            collection: entity.slug as never,
            depth: 0,
            ...(entity.hasDrafts ? { draft: false } : {}),
            limit: scanLimit,
            sort: '-updatedAt',
            locale: 'all' as never,
            overrideAccess: true,
          })

          const pendingIds: Array<string | number> = []
          for (const rawDoc of found.docs as Record<string, unknown>[]) {
            const rows = classifyDocumentTranslations({
              fields: entity.fields,
              doc: rawDoc,
              locales: runtime.options.locales,
              defaultSourceLocale: runtime.options.defaultSourceLocale,
              skipFields: runtime.options.skipFields,
            })
            const needsWork = rows.some((r) => r.status === 'missing' || r.status === 'stale_auto')
            if (needsWork) {
              pendingIds.push(rawDoc.id as string | number)
            }
          }

          const slice = pendingIds.slice(0, batchSize)
          let translatedFields = 0
          for (const docId of slice) {
            const res = await translateEntity({
              payload: req.payload,
              options: runtime.options,
              entity,
              id: docId,
            })
            translatedFields += res.fieldsTranslated
          }

          return jsonResponse({
            ok: true,
            processed: slice.length,
            translatedFields,
            remaining: Math.max(0, pendingIds.length - slice.length),
          })
        } catch (err) {
          return jsonResponse(
            { error: err instanceof Error ? err.message : 'Batch translation failed' },
            500,
          )
        }
      },
    },
  ]
}
