import type { Field } from 'payload'
import {
  collectLexicalTexts,
  hashLocalizedValue,
  isEmptyLocalized,
  previewLocalizedValue,
} from './lexical.js'
import {
  DEFAULT_SKIP_FIELDS,
  type FieldTranslationReportRow,
  type FieldTranslationStatus,
  type LocalizedEntry,
  type TranslationMetaEntry,
  type TranslationReason,
} from './types.js'
import { collectLocalizedEntries } from './walker.js'

export interface TranslationJob {
  entry: LocalizedEntry
  sourceLocale: string
  targetLocale: string
  reason: TranslationReason
  texts: string[]
  isRichText: boolean
}

export interface TranslationPlanResult {
  jobs: TranslationJob[]
  nextMeta: TranslationMetaEntry[]
  metaChanged: boolean
}

export function isIdenticalPhraseCopy(srcVal: unknown, dstVal: unknown): boolean {
  if (typeof srcVal !== 'string' || typeof dstVal !== 'string') return false
  const s = srcVal.trim()
  const d = dstVal.trim()
  if (!s || s !== d) return false
  // Single short proper nouns (e.g. "Casablanca" or "Milonga") stay untouched across locales.
  return s.length >= 8 && /\s/.test(s)
}

export function normalizeMetaList(raw: unknown): TranslationMetaEntry[] {
  if (!Array.isArray(raw)) return []
  const out: TranslationMetaEntry[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (typeof rec.p !== 'string' || typeof rec.t !== 'string' || typeof rec.h !== 'string') {
      continue
    }
    out.push({
      p: rec.p,
      t: rec.t,
      h: rec.h,
      ...(typeof rec.s === 'string' && rec.s ? { s: rec.s } : {}),
      ...(typeof rec.sh === 'string' && rec.sh ? { sh: rec.sh } : {}),
      ...(rec.manual === true ? { manual: true } : rec.manual === false ? { manual: false } : {}),
    })
  }
  return out
}

function getMetaKey(path: string, target: string): string {
  return `${path}\u0000${target}`
}

function cloneMeta(entries: TranslationMetaEntry[]): TranslationMetaEntry[] {
  return entries.map((e) => ({ ...e }))
}

function pickFallbackSource(
  map: Record<string, unknown>,
  order: string[],
): string | undefined {
  return order.find((loc) => !isEmptyLocalized(map[loc]))
}

function getNonEmptyLocales(map: Record<string, unknown>, locales: string[]): string[] {
  return locales.filter((loc) => !isEmptyLocalized(map[loc]))
}

function resolveSourceLocale(params: {
  entry: LocalizedEntry
  locales: string[]
  defaultSourceLocale: string
  preferredSourceLocale?: string
  metaByKey: Map<string, TranslationMetaEntry>
  force?: boolean
}): string | undefined {
  const { entry, locales, defaultSourceLocale, preferredSourceLocale, metaByKey, force } = params
  const nonEmpty = getNonEmptyLocales(entry.map, locales)
  if (nonEmpty.length === 0) return undefined

  const fallbackOrder = [
    defaultSourceLocale,
    ...locales.filter((l) => l !== defaultSourceLocale),
  ]

  // If the preferred locale is a specific valid locale and has text:
  if (preferredSourceLocale && locales.includes(preferredSourceLocale) && !isEmptyLocalized(entry.map[preferredSourceLocale])) {
    const prefMeta = metaByKey.get(getMetaKey(entry.path, preferredSourceLocale))
    // If preferred locale is NOT a known translated target of another source,
    // or it's the only non-empty locale, or force is set, treat it as the source.
    const isTargetOfOther =
      Boolean(prefMeta) &&
      typeof prefMeta?.s === 'string' &&
      prefMeta.s !== preferredSourceLocale &&
      !isEmptyLocalized(entry.map[prefMeta.s])
    const isLegacyTarget =
      Boolean(prefMeta) &&
      !prefMeta?.s &&
      defaultSourceLocale !== preferredSourceLocale &&
      !isEmptyLocalized(entry.map[defaultSourceLocale])

    if (force || nonEmpty.length === 1 || (!isTargetOfOther && !isLegacyTarget)) {
      return preferredSourceLocale
    }
    // Otherwise keep the original source locale so editing a target translation manually
    // does not overwrite the original source or sibling locales.
    if (prefMeta?.s && !isEmptyLocalized(entry.map[prefMeta.s])) {
      return prefMeta.s
    }
  }

  // Prefer the recorded source locale used for existing target entries on this field.
  for (const loc of locales) {
    const meta = metaByKey.get(getMetaKey(entry.path, loc))
    if (meta?.s && !isEmptyLocalized(entry.map[meta.s])) {
      return meta.s
    }
  }

  return pickFallbackSource(entry.map, fallbackOrder)
}

/**
 * Pure translation planner implementing:
 * 1. Manual edit detection on `preferredSourceLocale` (sets `manual: true` without clobbering siblings).
 * 2. Omnidirectional source selection.
 * 3. Missing-locale fill, stale-auto refresh (when `updateStaleAuto` is true), and identical-phrase retry.
 * 4. Full manual-edit protection.
 */
export function planDocumentTranslations(params: {
  fields: Field[]
  doc: Record<string, unknown>
  locales: string[]
  defaultSourceLocale: string
  preferredSourceLocale?: string
  changedPaths?: ReadonlySet<string>
  skipFields?: Set<string>
  updateStaleAuto?: boolean
  translateIdenticalPhraseCopies?: boolean
  force?: boolean
}): TranslationPlanResult {
  const skipFields = params.skipFields ?? new Set(DEFAULT_SKIP_FIELDS)
  const updateStaleAuto = params.updateStaleAuto !== false
  const translateCopies = params.translateIdenticalPhraseCopies !== false
  const force = params.force === true
  const changedPaths = params.changedPaths

  const entries = collectLocalizedEntries(params.fields, params.doc, skipFields)
  const nextMeta = cloneMeta(normalizeMetaList(params.doc.translationMeta))
  const metaByKey = new Map<string, TranslationMetaEntry>()
  for (const m of nextMeta) {
    metaByKey.set(getMetaKey(m.p, m.t), m)
  }

  let metaChanged = false
  const jobs: TranslationJob[] = []
  const pref = params.preferredSourceLocale

  for (const entry of entries) {
    // Step 1: Detect if a human edited a previously machine-translated locale.
    for (const loc of params.locales) {
      const m = metaByKey.get(getMetaKey(entry.path, loc))
      if (!m || m.manual) continue
      if (isEmptyLocalized(entry.map[loc])) continue
      const currentHash = hashLocalizedValue(entry.map[loc])
      if (currentHash !== m.h) {
        m.manual = true
        metaChanged = true
      }
    }

    // Step 2: Determine source locale for this field.
    const srcLocale = resolveSourceLocale({
      entry,
      locales: params.locales,
      defaultSourceLocale: params.defaultSourceLocale,
      preferredSourceLocale: pref && pref !== 'all' ? pref : undefined,
      metaByKey,
      force,
    })
    if (!srcLocale) continue

    const srcVal = entry.map[srcLocale]
    if (isEmptyLocalized(srcVal)) continue
    const isRichText = entry.field.type === 'richText'
    const srcTexts = isRichText ? collectLexicalTexts(srcVal) : [String(srcVal ?? '')]
    if (srcTexts.length === 0) continue
    const srcHash = hashLocalizedValue(srcVal)

    // Step 3: Decide per target locale.
    for (const targetLocale of params.locales) {
      if (targetLocale === srcLocale) continue
      const dstVal = entry.map[targetLocale]
      const meta = metaByKey.get(getMetaKey(entry.path, targetLocale))

      let reason: TranslationReason | null = null
      const sourceEdited = Boolean(
        updateStaleAuto &&
          pref &&
          pref !== 'all' &&
          srcLocale === pref &&
          changedPaths?.has(entry.path),
      )

      if (isEmptyLocalized(dstVal)) {
        reason = 'missing'
      } else if (force) {
        reason = 'forced'
      } else if (meta && !meta.manual) {
        const dstHash = hashLocalizedValue(dstVal)
        const stillMatchesMachine = dstHash === meta.h
        const effectiveSource = meta.s || params.defaultSourceLocale
        if (
          updateStaleAuto &&
          stillMatchesMachine &&
          meta.sh &&
          effectiveSource === srcLocale &&
          meta.sh !== srcHash
        ) {
          reason = 'stale_auto'
        } else if (sourceEdited && stillMatchesMachine) {
          reason = 'stale_auto'
        } else if (translateCopies && stillMatchesMachine && isIdenticalPhraseCopy(srcVal, dstVal)) {
          reason = 'identical_copy'
        }
      } else if (!meta) {
        if (sourceEdited) {
          reason = 'source_edited'
        } else if (translateCopies && isIdenticalPhraseCopy(srcVal, dstVal)) {
          reason = 'identical_copy'
        }
      }

      if (!reason) continue
      jobs.push({
        entry,
        sourceLocale: srcLocale,
        targetLocale,
        reason,
        texts: srcTexts,
        isRichText,
      })
    }
  }

  return { jobs, nextMeta, metaChanged }
}

/**
 * Updates or inserts a translation metadata entry for `(path, targetLocale)`.
 */
export function upsertMetaEntry(
  meta: TranslationMetaEntry[],
  entry: TranslationMetaEntry,
): void {
  const idx = meta.findIndex((m) => m.p === entry.p && m.t === entry.t)
  if (idx >= 0) {
    meta[idx] = entry
  } else {
    meta.push(entry)
  }
}

/**
 * Classifies every localized field/target pair in a document for the `/admin/translations` cockpit.
 */
export function classifyDocumentTranslations(params: {
  fields: Field[]
  doc: Record<string, unknown>
  locales: string[]
  defaultSourceLocale: string
  skipFields?: Set<string>
}): FieldTranslationReportRow[] {
  const skipFields = params.skipFields ?? new Set(DEFAULT_SKIP_FIELDS)
  const entries = collectLocalizedEntries(params.fields, params.doc, skipFields)
  const metaList = normalizeMetaList(params.doc.translationMeta)
  const metaByKey = new Map<string, TranslationMetaEntry>()
  for (const m of metaList) {
    metaByKey.set(getMetaKey(m.p, m.t), m)
  }

  const rows: FieldTranslationReportRow[] = []
  for (const entry of entries) {
    const srcLocale = resolveSourceLocale({
      entry,
      locales: params.locales,
      defaultSourceLocale: params.defaultSourceLocale,
      metaByKey,
    })
    if (!srcLocale) continue
    const srcVal = entry.map[srcLocale]
    if (isEmptyLocalized(srcVal)) continue
    const srcHash = hashLocalizedValue(srcVal)
    const sourcePreview = previewLocalizedValue(srcVal, 90)

    for (const targetLocale of params.locales) {
      if (targetLocale === srcLocale) continue
      const dstVal = entry.map[targetLocale]
      const meta = metaByKey.get(getMetaKey(entry.path, targetLocale))

      let status: FieldTranslationStatus
      if (isEmptyLocalized(dstVal)) {
        status = 'missing'
      } else if (meta) {
        const dstHash = hashLocalizedValue(dstVal)
        const effectiveSource = meta.s || params.defaultSourceLocale
        const sourceChanged = Boolean(meta.sh && effectiveSource === srcLocale && meta.sh !== srcHash)
        if (!meta.manual && dstHash === meta.h) {
          status = sourceChanged ? 'stale_auto' : 'auto'
        } else {
          status = sourceChanged ? 'manual_outdated' : 'manual'
        }
      } else {
        status = 'manual'
      }

      rows.push({
        path: entry.path,
        sourceLocale: srcLocale,
        targetLocale,
        status,
        sourcePreview,
      })
    }
  }

  return rows
}
