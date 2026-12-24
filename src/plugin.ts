import type {
  CollectionAfterChangeHook,
  CollectionConfig,
  Config,
  GlobalAfterChangeHook,
  GlobalConfig,
  Plugin,
} from 'payload'
import { buildAutoTranslateEndpoints } from './endpoints.js'
import {
  AsyncTranslationQueue,
  attachAutoTranslateRuntime,
  translateEntity,
  type AutoTranslateRuntime,
} from './engine.js'
import {
  DEFAULT_SKIP_FIELDS,
  type AutoTranslatePluginOptions,
  type ResolvedAutoTranslateOptions,
  type TargetEntityMeta,
} from './types.js'
import {
  diffChangedLocalizedPaths,
  hasFieldNamed,
  hasLocalizedTranslatableFields,
  TRANSLATION_META_FIELD_NAME,
  translationMetaField,
} from './walker.js'

function extractLocales(config: Config, explicit?: string[]): string[] {
  if (explicit && explicit.length > 0) return Array.from(new Set(explicit))
  const loc = config.localization
  if (!loc || !Array.isArray(loc.locales)) return []
  return Array.from(
    new Set(
      loc.locales.map((l) => (typeof l === 'string' ? l : l.code)).filter(Boolean),
    ),
  )
}

function labelToString(raw: unknown, fallback: string): string {
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>
    for (const v of Object.values(rec)) {
      if (typeof v === 'string' && v.trim()) return v.trim()
    }
  }
  return fallback
}

function resolveOptions(
  incomingConfig: Config,
  raw: AutoTranslatePluginOptions,
): ResolvedAutoTranslateOptions {
  const locales = extractLocales(incomingConfig, raw.locales)
  const locCfg = incomingConfig.localization
  const defaultSourceLocale =
    raw.defaultSourceLocale ||
    (locCfg && typeof locCfg.defaultLocale === 'string' ? locCfg.defaultLocale : locales[0] || 'en')

  const skipFields = new Set<string>([
    ...DEFAULT_SKIP_FIELDS,
    ...(raw.skipFields || []),
  ])

  const excludeCol = new Set(raw.excludeCollections || [])
  const excludeGlob = new Set(raw.excludeGlobals || [])

  const collections = (incomingConfig.collections || [])
    .filter((c) => {
      if (excludeCol.has(c.slug)) return false
      if (raw.collections) return raw.collections.includes(c.slug)
      return hasLocalizedTranslatableFields(c.fields, skipFields)
    })
    .map((c) => c.slug)

  const globals = (incomingConfig.globals || [])
    .filter((g) => {
      if (excludeGlob.has(g.slug)) return false
      if (raw.globals) return raw.globals.includes(g.slug)
      return hasLocalizedTranslatableFields(g.fields, skipFields)
    })
    .map((g) => g.slug)

  const adminViewPath = (raw.adminViewPath || '/translations').startsWith('/')
    ? raw.adminViewPath || '/translations'
    : `/${raw.adminViewPath}`
  const apiBasePath = (raw.apiBasePath || '/auto-translate').startsWith('/')
    ? raw.apiBasePath || '/auto-translate'
    : `/${raw.apiBasePath}`

  return {
    disabled: raw.disabled === true,
    provider: raw.provider,
    collections,
    globals,
    locales,
    defaultSourceLocale,
    skipFields,
    translationContext: raw.translationContext,
    mode: raw.mode ?? 'async',
    asyncDebounceMs: raw.asyncDebounceMs ?? 500,
    updateStaleAuto: raw.updateStaleAuto ?? true,
    translateIdenticalPhraseCopies: raw.translateIdenticalPhraseCopies ?? true,
    stripEmDash: raw.stripEmDash ?? true,
    publishedOnly: raw.publishedOnly ?? true,
    skipInTest: raw.skipInTest ?? true,
    adminView: raw.adminView ?? true,
    adminViewPath,
    adminNavLink: raw.adminNavLink ?? true,
    adminLanguage: raw.adminLanguage ?? 'en',
    apiBasePath,
    reportLimitPerCollection: raw.reportLimitPerCollection ?? 200,
    accessCheck: raw.accessCheck ?? ((req) => Boolean(req.user)),
    onTranslated: raw.onTranslated,
  }
}

function shouldSkipHook(params: {
  options: ResolvedAutoTranslateOptions
  context?: Record<string, unknown>
  reqContext?: Record<string, unknown>
  hasUser: boolean
  skipHeader: string | null
  doc: unknown
}): boolean {
  const { options, context, reqContext, hasUser, skipHeader, doc } = params
  if (options.disabled) return true
  if (process.env.AUTO_TRANSLATE_DISABLED === '1') return true
  if (options.skipInTest && process.env.VITEST) return true
  if (context?.skipAutoTranslate || reqContext?.skipAutoTranslate) return true
  if (hasUser && skipHeader === '1') return true
  if (
    options.publishedOnly &&
    doc &&
    typeof doc === 'object' &&
    '_status' in doc &&
    (doc as { _status?: unknown })._status !== 'published'
  ) {
    return true
  }
  return false
}

export const autoTranslatePlugin =
  (rawOptions: AutoTranslatePluginOptions): Plugin =>
  (incomingConfig: Config): Config => {
    const options = resolveOptions(incomingConfig, rawOptions)
    if (options.locales.length < 2) {
      return incomingConfig
    }

    const colSet = new Set(options.collections)
    const globSet = new Set(options.globals)
    const entities: TargetEntityMeta[] = []
    const entityMap = new Map<string, TargetEntityMeta>()

    // Track the active Payload instance for async background execution.
    let activePayload: import('payload').Payload | null = null

    const queue = new AsyncTranslationQueue({
      debounceMs: options.asyncDebounceMs,
      runTask: async (task) => {
        if (!activePayload) return
        const entity = entityMap.get(`${task.kind}:${task.slug}`)
        if (!entity) return
        try {
          await translateEntity({
            payload: activePayload,
            options,
            entity,
            id: task.id,
            sourceLocale: task.sourceLocale,
            changedPaths: task.changedPaths,
            isAsync: true,
            onStaleDoc: () => {
              queue.enqueue(task)
            },
          })
        } catch (err) {
          activePayload.logger?.warn?.(
            `[auto-translate] ${task.kind}:${task.slug}${task.id != null ? `/${task.id}` : ''}: ${err instanceof Error ? err.message : String(err)}`,
          )
        }
      },
    })

    const runtime: AutoTranslateRuntime = { options, entities, entityMap, queue }

    const collections: CollectionConfig[] = (incomingConfig.collections || []).map((col) => {
      if (!colSet.has(col.slug)) return col

      const nextFields = hasFieldNamed(col.fields, TRANSLATION_META_FIELD_NAME)
        ? col.fields
        : [...col.fields, translationMetaField]

      const meta: TargetEntityMeta = {
        kind: 'collection',
        slug: col.slug,
        label: labelToString(col.labels?.plural, col.slug),
        fields: nextFields,
        hasDrafts: Boolean(
          col.versions && typeof col.versions === 'object' && col.versions.drafts,
        ),
      }
      entities.push(meta)
      entityMap.set(`collection:${col.slug}`, meta)

      const hook: CollectionAfterChangeHook = async ({ doc, previousDoc, req, context }) => {
        activePayload = req.payload
        attachAutoTranslateRuntime(req.payload, runtime)
        if (
          shouldSkipHook({
            options,
            context: context as Record<string, unknown> | undefined,
            reqContext: req.context as Record<string, unknown> | undefined,
            hasUser: Boolean(req.user),
            skipHeader: req.headers?.get?.('x-skip-auto-translate') ?? null,
            doc,
          })
        ) {
          return doc
        }
        if (!doc?.id) return doc

        const sourceLocale =
          typeof req.locale === 'string' && options.locales.includes(req.locale)
            ? req.locale
            : undefined

        const changedPaths =
          sourceLocale && previousDoc && typeof previousDoc === 'object'
            ? diffChangedLocalizedPaths(
                meta.fields,
                previousDoc as Record<string, unknown>,
                doc as Record<string, unknown>,
                options.skipFields,
              )
            : undefined

        if (options.mode === 'sync') {
          try {
            const result = await translateEntity({
              payload: req.payload,
              options,
              entity: meta,
              id: doc.id,
              sourceLocale,
              changedPaths,
              req,
            })
            if (result.updatedAt) {
              return { ...doc, updatedAt: result.updatedAt }
            }
          } catch (err) {
            req.payload.logger?.warn?.(
              `[auto-translate] collection:${col.slug}/${doc.id}: ${err instanceof Error ? err.message : String(err)}`,
            )
          }
        } else {
          queue.enqueue({
            kind: 'collection',
            slug: col.slug,
            id: doc.id,
            sourceLocale,
            changedPaths,
          })
        }
        return doc
      }

      return {
        ...col,
        fields: nextFields,
        hooks: {
          ...col.hooks,
          afterChange: [...(col.hooks?.afterChange || []), hook],
        },
      }
    })

    const globals: GlobalConfig[] = (incomingConfig.globals || []).map((glob) => {
      if (!globSet.has(glob.slug)) return glob

      const nextFields = hasFieldNamed(glob.fields, TRANSLATION_META_FIELD_NAME)
        ? glob.fields
        : [...glob.fields, translationMetaField]

      const meta: TargetEntityMeta = {
        kind: 'global',
        slug: glob.slug,
        label: labelToString(glob.label, glob.slug),
        fields: nextFields,
        hasDrafts: Boolean(
          glob.versions && typeof glob.versions === 'object' && glob.versions.drafts,
        ),
      }
      entities.push(meta)
      entityMap.set(`global:${glob.slug}`, meta)

      const hook: GlobalAfterChangeHook = async ({ doc, previousDoc, req, context }) => {
        activePayload = req.payload
        attachAutoTranslateRuntime(req.payload, runtime)
        if (
          shouldSkipHook({
            options,
            context: context as Record<string, unknown> | undefined,
            reqContext: req.context as Record<string, unknown> | undefined,
            hasUser: Boolean(req.user),
            skipHeader: req.headers?.get?.('x-skip-auto-translate') ?? null,
            doc,
          })
        ) {
          return doc
        }

        const sourceLocale =
          typeof req.locale === 'string' && options.locales.includes(req.locale)
            ? req.locale
            : undefined

        const changedPaths =
          sourceLocale &&
          previousDoc &&
          typeof previousDoc === 'object' &&
          doc &&
          typeof doc === 'object'
            ? diffChangedLocalizedPaths(
                meta.fields,
                previousDoc as Record<string, unknown>,
                doc as Record<string, unknown>,
                options.skipFields,
              )
            : undefined

        if (options.mode === 'sync') {
          try {
            const result = await translateEntity({
              payload: req.payload,
              options,
              entity: meta,
              sourceLocale,
              changedPaths,
              req,
            })
            if (result.updatedAt && doc && typeof doc === 'object') {
              return { ...(doc as Record<string, unknown>), updatedAt: result.updatedAt }
            }
          } catch (err) {
            req.payload.logger?.warn?.(
              `[auto-translate] global:${glob.slug}: ${err instanceof Error ? err.message : String(err)}`,
            )
          }
        } else {
          queue.enqueue({
            kind: 'global',
            slug: glob.slug,
            sourceLocale,
            changedPaths,
          })
        }
        return doc
      }

      return {
        ...glob,
        fields: nextFields,
        hooks: {
          ...glob.hooks,
          afterChange: [...(glob.hooks?.afterChange || []), hook],
        },
      }
    })

    const existingOnInit = incomingConfig.onInit
    const onInit: Config['onInit'] = async (payload) => {
      activePayload = payload
      attachAutoTranslateRuntime(payload, runtime)
      if (existingOnInit) {
        await existingOnInit(payload)
      }
    }

    const admin = { ...(incomingConfig.admin || {}) }
    const components = { ...(admin.components || {}) }

    if (options.adminView) {
      components.views = {
        ...(components.views || {}),
        autoTranslate: {
          path: options.adminViewPath as `/${string}`,
          Component: {
            path: 'payload-auto-translate/client#TranslationsView',
            clientProps: {
              apiBasePath: options.apiBasePath,
              language: options.adminLanguage,
            },
          },
        },
      }
    }

    if (options.adminNavLink && options.adminView) {
      components.afterNavLinks = [
        ...(components.afterNavLinks || []),
        {
          path: 'payload-auto-translate/client#TranslationsNavLink',
          clientProps: {
            adminViewPath: options.adminViewPath,
            language: options.adminLanguage,
          },
        },
      ]
    }

    admin.components = components

    return {
      ...incomingConfig,
      collections,
      globals,
      admin,
      endpoints: [...(incomingConfig.endpoints || []), ...buildAutoTranslateEndpoints(runtime)],
      onInit,
    }
  }
