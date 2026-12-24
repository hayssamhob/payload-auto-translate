export { autoTranslatePlugin } from './plugin.js'
export {
  AsyncTranslationQueue,
  buildTranslationReport,
  getAutoTranslateRuntime,
  translateDocumentById,
  translateEntity,
  translateGlobalBySlug,
  type AutoTranslateRuntime,
  type QueuedTranslationTask,
  type TranslateExecutionResult,
} from './engine.js'
export {
  classifyDocumentTranslations,
  isIdenticalPhraseCopy,
  normalizeMetaList,
  planDocumentTranslations,
  upsertMetaEntry,
  type TranslationJob,
  type TranslationPlanResult,
} from './planner.js'
export {
  collectLexicalTexts,
  hashLocalizedValue,
  hashStrings,
  hashStringsLegacy,
  isEmptyLocalized,
  lexicalTextNodes,
  preserveOuterWhitespace,
  previewLocalizedValue,
  replaceLexicalTexts,
  sanitizeNoEmDash,
  withTranslatedLexical,
} from './lexical.js'
export {
  collectLocalizedEntries,
  diffChangedLocalizedPaths,
  ensureRequiredLocalizedFallbacks,
  hasFieldNamed,
  hasLocalizedTranslatableFields,
  TRANSLATION_META_FIELD_NAME,
  translationMetaField,
} from './walker.js'
export {
  batchTranslate,
  createFallbackProvider,
  customProvider,
  hubProvider,
  libreTranslateProvider,
  localeDisplayName,
  openAICompatibleProvider,
  type HubProviderOptions,
  type LibreTranslateProviderOptions,
  type OpenAICompatibleProviderOptions,
} from './providers.js'
export * from './exports/types.js'
