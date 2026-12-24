import type { Field, PayloadRequest } from 'payload'

export interface TranslationContext {
  siteName?: string
  domain?: string
  glossary?: string[]
  instructions?: string
  collection?: string
  global?: string
}

export interface TranslateBatchRequest {
  texts: string[]
  sourceLocale: string
  targetLocale: string
  context?: TranslationContext
}

export interface TranslationProvider {
  name: string
  isConfigured: () => boolean
  translateBatch: (req: TranslateBatchRequest) => Promise<string[]>
}

/**
 * Stored in the hidden `translationMeta` JSON field on every enabled collection/global.
 * Backward-compatible with legacy `{ p, t, h }` records from Casa Tango Club.
 */
export interface TranslationMetaEntry {
  /** Dotted path inside the document, e.g. `layout[2].heading` or `seo.metaTitle`. */
  p: string
  /** Target locale code, e.g. `'en'` or `'es'`. */
  t: string
  /** 12-char SHA-1 hash of the last machine-translated output written to `t`. */
  h: string
  /** Source locale code used to generate `t`. Optional for legacy entries. */
  s?: string
  /** 12-char SHA-1 hash of the source value used to generate `t`. Optional for legacy entries. */
  sh?: string
  /** True when a human edited the target locale after machine translation. */
  manual?: boolean
}

export type FieldTranslationStatus =
  | 'missing'
  | 'stale_auto'
  | 'auto'
  | 'manual'
  | 'manual_outdated'

export type TranslationReason = 'missing' | 'stale_auto' | 'source_edited' | 'identical_copy' | 'forced'

export type AdminLanguage = 'en' | 'fr' | 'es'

export interface TranslatedCallbackInfo {
  kind: 'collection' | 'global'
  slug: string
  id?: string | number
  fieldsTranslated: number
  targetLocales: string[]
}

export interface AutoTranslatePluginOptions {
  disabled?: boolean
  provider: TranslationProvider
  collections?: string[]
  excludeCollections?: string[]
  globals?: string[]
  excludeGlobals?: string[]
  locales?: string[]
  defaultSourceLocale?: string
  skipFields?: string[]
  translationContext?: TranslationContext
  mode?: 'async' | 'sync'
  asyncDebounceMs?: number
  updateStaleAuto?: boolean
  translateIdenticalPhraseCopies?: boolean
  stripEmDash?: boolean
  publishedOnly?: boolean
  skipInTest?: boolean
  adminView?: boolean
  adminViewPath?: string
  adminNavLink?: boolean
  adminLanguage?: AdminLanguage
  apiBasePath?: string
  reportLimitPerCollection?: number
  accessCheck?: (req: PayloadRequest) => boolean | Promise<boolean>
  onTranslated?: (info: TranslatedCallbackInfo) => void | Promise<void>
}

export interface ResolvedAutoTranslateOptions {
  disabled: boolean
  provider: TranslationProvider
  collections: string[]
  globals: string[]
  locales: string[]
  defaultSourceLocale: string
  skipFields: Set<string>
  translationContext?: TranslationContext
  mode: 'async' | 'sync'
  asyncDebounceMs: number
  updateStaleAuto: boolean
  translateIdenticalPhraseCopies: boolean
  stripEmDash: boolean
  publishedOnly: boolean
  skipInTest: boolean
  adminView: boolean
  adminViewPath: string
  adminNavLink: boolean
  adminLanguage: AdminLanguage
  apiBasePath: string
  reportLimitPerCollection: number
  accessCheck: (req: PayloadRequest) => boolean | Promise<boolean>
  onTranslated?: (info: TranslatedCallbackInfo) => void | Promise<void>
}

export interface TargetEntityMeta {
  kind: 'collection' | 'global'
  slug: string
  label: string
  fields: Field[]
  hasDrafts: boolean
}

export interface LocalizedEntry {
  /** Dotted path inside the doc, e.g. `layout[2].heading` or `seo.metaTitle`. */
  path: string
  /** Top-level field name to include in minimal PATCH payloads. */
  topLevelField: string
  field: Field
  /** Mutable `{ [locale]: value }` map pointing directly into the loaded doc. */
  map: Record<string, unknown>
}

export interface FieldTranslationReportRow {
  path: string
  sourceLocale: string
  targetLocale: string
  status: FieldTranslationStatus
  sourcePreview: string
}

export interface DocTranslationReportRow {
  id: string | number
  title: string
  editHref: string
  fields: FieldTranslationReportRow[]
}

export interface SectionTranslationReport {
  kind: 'collection' | 'global'
  slug: string
  label: string
  totalDocs: number
  page: number
  limit: number
  hasMore: boolean
  docs: DocTranslationReportRow[]
}

export interface TranslationReportResponse {
  engine: boolean
  providerName: string
  locales: string[]
  defaultSourceLocale: string
  generatedAt: string
  sections: SectionTranslationReport[]
}

export const DEFAULT_SKIP_FIELDS: readonly string[] = [
  'slug',
  'url',
  'href',
  'link',
  'website',
  'email',
  'phone',
  'whatsapp',
  'videoUrl',
  'embedUrl',
  'mapUrl',
  'formUrl',
  'registrationUrl',
  'apiKey',
  'anchorId',
  'blockName',
  'key',
  'translationMeta',
  'code',
  'currency',
]
