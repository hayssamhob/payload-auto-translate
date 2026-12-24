import type { Field, Payload, PayloadRequest } from 'payload'
import {
  hashLocalizedValue,
  preserveOuterWhitespace,
  sanitizeNoEmDash,
  withTranslatedLexical,
} from './lexical.js'
import {
  classifyDocumentTranslations,
  planDocumentTranslations,
  upsertMetaEntry,
  type TranslationJob,
} from './planner.js'
import type {
  DocTranslationReportRow,
  ResolvedAutoTranslateOptions,
  SectionTranslationReport,
  TargetEntityMeta,
  TranslationReportResponse,
} from './types.js'
import { collectLocalizedEntries, ensureRequiredLocalizedFallbacks } from './walker.js'

const MAX_QUEUE_SIZE = 500
const SKIP_CONTEXT = { skipAutoTranslate: true, skipAutoEnrich: true } as const

export interface AutoTranslateRuntime {
  options: ResolvedAutoTranslateOptions
  entities: TargetEntityMeta[]
  entityMap: Map<string, TargetEntityMeta>
  queue: AsyncTranslationQueue
}

const RUNTIME_KEY = Symbol.for('payload-auto-translate.runtime')

export function attachAutoTranslateRuntime(
  payload: Payload,
  runtime: AutoTranslateRuntime,
): void {
  ;(payload as unknown as Record<symbol, AutoTranslateRuntime>)[RUNTIME_KEY] = runtime
}

export function getAutoTranslateRuntime(payload: Payload): AutoTranslateRuntime | undefined {
  return (payload as unknown as Record<symbol, AutoTranslateRuntime>)[RUNTIME_KEY]
}

export interface QueuedTranslationTask {
  kind: 'collection' | 'global'
  slug: string
  id?: string | number
  sourceLocale?: string
  changedPaths?: string[]
}

function mergeTaskChangedPaths(
  existing: QueuedTranslationTask | undefined,
  incoming: QueuedTranslationTask,
): QueuedTranslationTask {
  if (!existing?.changedPaths?.length && !incoming.changedPaths?.length) {
    return incoming
  }
  const merged = Array.from(
    new Set([...(existing?.changedPaths || []), ...(incoming.changedPaths || [])]),
  )
  return { ...incoming, changedPaths: merged }
}

/**
 * Bounded, debounced post-commit translation queue.
 * Coalesces rapid edits on the same document and schedules a single follow-up pass
 * if another edit arrives while a translation is already in flight.
 */
export class AsyncTranslationQueue {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly pendingTasks = new Map<string, QueuedTranslationTask>()
  private readonly inFlight = new Set<string>()
  private readonly pendingRerun = new Map<string, QueuedTranslationTask>()
  private readonly debounceMs: number
  private readonly maxSize: number
  private readonly runTask: (task: QueuedTranslationTask) => Promise<void>

  constructor(options: {
    debounceMs: number
    maxSize?: number
    runTask: (task: QueuedTranslationTask) => Promise<void>
  }) {
    this.debounceMs = Math.max(0, options.debounceMs)
    this.maxSize = options.maxSize ?? MAX_QUEUE_SIZE
    this.runTask = options.runTask
  }

  private keyOf(task: QueuedTranslationTask): string {
    return `${task.kind}:${task.slug}:${task.id ?? 'global'}`
  }

  enqueue(task: QueuedTranslationTask): boolean {
    const key = this.keyOf(task)
    if (this.inFlight.has(key)) {
      if (this.pendingRerun.size >= this.maxSize && !this.pendingRerun.has(key)) {
        return false
      }
      this.pendingRerun.set(key, mergeTaskChangedPaths(this.pendingRerun.get(key), task))
      return true
    }

    const existingTimer = this.timers.get(key)
    const mergedTask = mergeTaskChangedPaths(this.pendingTasks.get(key), task)
    if (existingTimer) {
      clearTimeout(existingTimer)
    } else if (this.timers.size >= this.maxSize) {
      return false
    }

    this.pendingTasks.set(key, mergedTask)
    const timer = setTimeout(() => {
      this.timers.delete(key)
      const toRun = this.pendingTasks.get(key) || mergedTask
      this.pendingTasks.delete(key)
      void this.execute(key, toRun)
    }, this.debounceMs)
    timer.unref?.()
    this.timers.set(key, timer)
    return true
  }

  private async execute(key: string, task: QueuedTranslationTask): Promise<void> {
    this.inFlight.add(key)
    try {
      await this.runTask(task)
    } finally {
      this.inFlight.delete(key)
      const rerun = this.pendingRerun.get(key)
      if (rerun) {
        this.pendingRerun.delete(key)
        this.enqueue(rerun)
      }
    }
  }

  size(): number {
    return this.timers.size + this.inFlight.size
  }

  clear(): void {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.pendingTasks.clear()
    this.pendingRerun.clear()
  }
}

export interface TranslateExecutionResult {
  fieldsTranslated: number
  targetLocales: string[]
  skippedStale?: boolean
  metaUpdated?: boolean
  updatedAt?: string
}

function getDocTitle(doc: Record<string, unknown>, locales: string[]): string {
  for (const key of ['title', 'name', 'filename', 'slug']) {
    const val = doc[key]
    if (typeof val === 'string' && val.trim()) return val.trim()
    if (val && typeof val === 'object') {
      const rec = val as Record<string, unknown>
      for (const loc of locales) {
        const localized = rec[loc]
        if (typeof localized === 'string' && localized.trim()) return localized.trim()
      }
    }
  }
  return String(doc.id ?? '')
}

async function applyTranslationPlan(params: {
  options: ResolvedAutoTranslateOptions
  kind: 'collection' | 'global'
  slug: string
  fields: Field[]
  doc: Record<string, unknown>
  sourceLocale?: string
  changedPaths?: string[]
  force?: boolean
}): Promise<{
  patchData: Record<string, unknown>
  fieldsTranslated: number
  targetLocales: string[]
  metaUpdated: boolean
}> {
  const { options, kind, slug, fields, doc, sourceLocale, changedPaths, force } = params
  const plan = planDocumentTranslations({
    fields,
    doc,
    locales: options.locales,
    defaultSourceLocale: options.defaultSourceLocale,
    preferredSourceLocale: sourceLocale,
    changedPaths: changedPaths && changedPaths.length > 0 ? new Set(changedPaths) : undefined,
    skipFields: options.skipFields,
    updateStaleAuto: options.updateStaleAuto,
    translateIdenticalPhraseCopies: options.translateIdenticalPhraseCopies,
    force,
  })

  const touchedTopLevel = new Set<string>()
  const translatedLocales = new Set<string>()
  let fieldsTranslated = 0

  if (plan.jobs.length > 0 && options.provider.isConfigured()) {
    // Group jobs by (sourceLocale, targetLocale) to minimize provider calls.
    const groups = new Map<string, TranslationJob[]>()
    for (const job of plan.jobs) {
      const groupKey = `${job.sourceLocale}\u0000${job.targetLocale}`
      const list = groups.get(groupKey) || []
      list.push(job)
      groups.set(groupKey, list)
    }

    for (const groupJobs of groups.values()) {
      const srcLoc = groupJobs[0].sourceLocale
      const dstLoc = groupJobs[0].targetLocale
      const flatTexts = groupJobs.flatMap((j) => j.texts)

      const outputs = await options.provider.translateBatch({
        texts: flatTexts,
        sourceLocale: srcLoc,
        targetLocale: dstLoc,
        context: {
          ...options.translationContext,
          ...(kind === 'collection' ? { collection: slug } : { global: slug }),
        },
      })

      let offset = 0
      for (const job of groupJobs) {
        const rawSlice = outputs.slice(offset, offset + job.texts.length)
        offset += job.texts.length
        const cleanedSlice = rawSlice.map((outText, idx) => {
          const base = options.stripEmDash ? sanitizeNoEmDash(outText) : outText
          return preserveOuterWhitespace(job.texts[idx], base)
        })

        const srcVal = job.entry.map[srcLoc]
        if (job.isRichText) {
          const nextTree = withTranslatedLexical(srcVal, cleanedSlice, {
            stripEmDash: options.stripEmDash,
          })
          job.entry.map[dstLoc] = nextTree
        } else {
          job.entry.map[dstLoc] = cleanedSlice[0]
        }

        const nextHash = hashLocalizedValue(job.entry.map[dstLoc])
        const srcHash = hashLocalizedValue(srcVal)
        upsertMetaEntry(plan.nextMeta, {
          p: job.entry.path,
          t: dstLoc,
          h: nextHash,
          s: srcLoc,
          sh: srcHash,
          manual: false,
        })
        touchedTopLevel.add(job.entry.topLevelField)
        translatedLocales.add(dstLoc)
        fieldsTranslated += 1
      }
    }
  }

  // Ensure required localized fields never have null/undefined in PostgreSQL writes.
  if (touchedTopLevel.size > 0) {
    const allEntries = collectLocalizedEntries(fields, doc, options.skipFields)
    const fallbackOrder = [
      options.defaultSourceLocale,
      ...options.locales.filter((l) => l !== options.defaultSourceLocale),
    ]
    const reqFix = ensureRequiredLocalizedFallbacks(allEntries, options.locales, fallbackOrder)
    for (const top of reqFix.touchedTopLevelFields) {
      touchedTopLevel.add(top)
    }
  }

  const patchData: Record<string, unknown> = {}
  for (const topField of touchedTopLevel) {
    if (topField in doc) {
      patchData[topField] = doc[topField]
    }
  }

  const metaUpdated = plan.metaChanged || fieldsTranslated > 0
  if (metaUpdated) {
    patchData.translationMeta = plan.nextMeta
  }

  return {
    patchData,
    fieldsTranslated,
    targetLocales: Array.from(translatedLocales),
    metaUpdated,
  }
}

export async function translateEntity(params: {
  payload: Payload
  options: ResolvedAutoTranslateOptions
  entity: TargetEntityMeta
  id?: string | number
  sourceLocale?: string
  changedPaths?: string[]
  force?: boolean
  req?: PayloadRequest
  isAsync?: boolean
  onStaleDoc?: () => void
}): Promise<TranslateExecutionResult> {
  const { payload, options, entity, id, sourceLocale, changedPaths, force, req, isAsync, onStaleDoc } = params

  const draftFlag = entity.hasDrafts ? (req ? true : false) : undefined

  const full =
    entity.kind === 'collection'
      ? ((await payload.findByID({
          collection: entity.slug as never,
          id: id as never,
          depth: 0,
          ...(draftFlag !== undefined ? { draft: draftFlag } : {}),
          locale: 'all' as never,
          overrideAccess: true,
          ...(req ? { req } : {}),
        })) as Record<string, unknown>)
      : ((await payload.findGlobal({
          slug: entity.slug as never,
          depth: 0,
          ...(draftFlag !== undefined ? { draft: draftFlag } : {}),
          locale: 'all' as never,
          overrideAccess: true,
          ...(req ? { req } : {}),
        })) as Record<string, unknown>)

  if (!full) {
    return { fieldsTranslated: 0, targetLocales: [] }
  }

  const beforeUpdatedAt = typeof full.updatedAt === 'string' ? full.updatedAt : undefined

  const { patchData, fieldsTranslated, targetLocales, metaUpdated } = await applyTranslationPlan({
    options,
    kind: entity.kind,
    slug: entity.slug,
    fields: entity.fields,
    doc: full,
    sourceLocale,
    changedPaths,
    force,
  })

  if (Object.keys(patchData).length === 0) {
    return { fieldsTranslated: 0, targetLocales: [], metaUpdated: false }
  }

  // Optimistic concurrency guard for async runs: skip stale write if edited mid-translation.
  if (isAsync && beforeUpdatedAt) {
    const fresh =
      entity.kind === 'collection'
        ? ((await payload.findByID({
            collection: entity.slug as never,
            id: id as never,
            depth: 0,
            ...(entity.hasDrafts ? { draft: false } : {}),
            overrideAccess: true,
          })) as Record<string, unknown> | null)
        : ((await payload.findGlobal({
            slug: entity.slug as never,
            depth: 0,
            ...(entity.hasDrafts ? { draft: false } : {}),
            overrideAccess: true,
          })) as Record<string, unknown> | null)
    const currentUpdatedAt = typeof fresh?.updatedAt === 'string' ? fresh.updatedAt : undefined
    if (currentUpdatedAt && currentUpdatedAt !== beforeUpdatedAt) {
      onStaleDoc?.()
      return { fieldsTranslated: 0, targetLocales: [], skippedStale: true }
    }
  }

  let updatedAt: string | undefined
  if (entity.kind === 'collection') {
    const updated = (await payload.update({
      collection: entity.slug as never,
      id: id as never,
      locale: 'all' as never,
      data: patchData as never,
      ...(entity.hasDrafts ? { draft: false } : {}),
      overrideAccess: true,
      context: SKIP_CONTEXT,
      ...(req ? { req } : {}),
    })) as Record<string, unknown> | undefined
    if (updated && typeof updated.updatedAt === 'string') {
      updatedAt = updated.updatedAt
    }
  } else {
    const updated = (await payload.updateGlobal({
      slug: entity.slug as never,
      locale: 'all' as never,
      data: patchData as never,
      ...(entity.hasDrafts ? { draft: false } : {}),
      overrideAccess: true,
      context: SKIP_CONTEXT,
      ...(req ? { req } : {}),
    })) as Record<string, unknown> | undefined
    if (updated && typeof updated.updatedAt === 'string') {
      updatedAt = updated.updatedAt
    }
  }

  if (fieldsTranslated > 0 && options.onTranslated) {
    try {
      await options.onTranslated({
        kind: entity.kind,
        slug: entity.slug,
        ...(entity.kind === 'collection' ? { id } : {}),
        fieldsTranslated,
        targetLocales,
      })
    } catch {
      // Non-blocking callback
    }
  }

  return { fieldsTranslated, targetLocales, metaUpdated, ...(updatedAt ? { updatedAt } : {}) }
}

/**
 * Convenience helper for host code needing immediate synchronous translation of a single document.
 */
export async function translateDocumentById(
  payload: Payload,
  params: {
    collection: string
    id: string | number
    sourceLocale?: string
    force?: boolean
    req?: PayloadRequest
  },
): Promise<TranslateExecutionResult> {
  const runtime = getAutoTranslateRuntime(payload)
  if (!runtime) {
    return { fieldsTranslated: 0, targetLocales: [] }
  }
  const entity = runtime.entityMap.get(`collection:${params.collection}`)
  if (!entity) {
    return { fieldsTranslated: 0, targetLocales: [] }
  }
  return translateEntity({
    payload,
    options: runtime.options,
    entity,
    id: params.id,
    sourceLocale: params.sourceLocale,
    force: params.force,
    req: params.req,
  })
}

export async function translateGlobalBySlug(
  payload: Payload,
  params: {
    slug: string
    sourceLocale?: string
    force?: boolean
    req?: PayloadRequest
  },
): Promise<TranslateExecutionResult> {
  const runtime = getAutoTranslateRuntime(payload)
  if (!runtime) {
    return { fieldsTranslated: 0, targetLocales: [] }
  }
  const entity = runtime.entityMap.get(`global:${params.slug}`)
  if (!entity) {
    return { fieldsTranslated: 0, targetLocales: [] }
  }
  return translateEntity({
    payload,
    options: runtime.options,
    entity,
    sourceLocale: params.sourceLocale,
    force: params.force,
    req: params.req,
  })
}

export async function buildTranslationReport(params: {
  payload: Payload
  runtime: AutoTranslateRuntime
  slug?: string
  page?: number
  limit?: number
}): Promise<TranslationReportResponse> {
  const { payload, runtime } = params
  const { options, entities } = runtime
  const page = Math.max(1, Number(params.page) || 1)
  const defaultLimit = options.reportLimitPerCollection
  const limit = Math.min(200, Math.max(1, Number(params.limit) || defaultLimit))

  const selected = params.slug
    ? entities.filter((e) => e.slug === params.slug)
    : entities

  const sections: SectionTranslationReport[] = []

  for (const entity of selected) {
    if (entity.kind === 'collection') {
      const res = await payload.find({
        collection: entity.slug as never,
        depth: 0,
        ...(entity.hasDrafts ? { draft: false } : {}),
        limit,
        page,
        sort: '-updatedAt',
        locale: 'all' as never,
        overrideAccess: true,
      })
      const docs: DocTranslationReportRow[] = (res.docs as Record<string, unknown>[]).map((doc) => ({
        id: doc.id as string | number,
        title: getDocTitle(doc, options.locales),
        editHref: `/admin/collections/${entity.slug}/${doc.id}`,
        fields: classifyDocumentTranslations({
          fields: entity.fields,
          doc,
          locales: options.locales,
          defaultSourceLocale: options.defaultSourceLocale,
          skipFields: options.skipFields,
        }),
      }))
      sections.push({
        kind: 'collection',
        slug: entity.slug,
        label: entity.label,
        totalDocs: res.totalDocs,
        page,
        limit,
        hasMore: Boolean(res.hasNextPage),
        docs,
      })
    } else {
      const doc = (await payload.findGlobal({
        slug: entity.slug as never,
        depth: 0,
        ...(entity.hasDrafts ? { draft: false } : {}),
        locale: 'all' as never,
        overrideAccess: true,
      })) as Record<string, unknown>
      sections.push({
        kind: 'global',
        slug: entity.slug,
        label: entity.label,
        totalDocs: 1,
        page: 1,
        limit: 1,
        hasMore: false,
        docs: [
          {
            id: entity.slug,
            title: entity.label,
            editHref: `/admin/globals/${entity.slug}`,
            fields: classifyDocumentTranslations({
              fields: entity.fields,
              doc,
              locales: options.locales,
              defaultSourceLocale: options.defaultSourceLocale,
              skipFields: options.skipFields,
            }),
          },
        ],
      })
    }
  }

  return {
    engine: options.provider.isConfigured(),
    providerName: options.provider.name,
    locales: options.locales,
    defaultSourceLocale: options.defaultSourceLocale,
    generatedAt: new Date().toISOString(),
    sections,
  }
}
