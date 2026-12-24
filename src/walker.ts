import type { Field } from 'payload'
import { hashLocalizedValue, isEmptyLocalized } from './lexical.js'
import { DEFAULT_SKIP_FIELDS, type LocalizedEntry } from './types.js'

export const TRANSLATION_META_FIELD_NAME = 'translationMeta'

/**
 * Hidden JSON field recording machine-translated signatures per document/global.
 * Read-blocked on the public API; internal code uses overrideAccess.
 */
export const translationMetaField: Field = {
  name: TRANSLATION_META_FIELD_NAME,
  type: 'json',
  hidden: true,
  access: { read: () => false },
  admin: {
    readOnly: true,
    disableListColumn: true,
    disableListFilter: true,
  },
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined
}

function isTranslatableField(field: Field, name: string, skipFields: Set<string>): boolean {
  return (
    (field.type === 'text' || field.type === 'textarea' || field.type === 'richText') &&
    !skipFields.has(name)
  )
}

export function hasFieldNamed(fields: Field[], targetName: string): boolean {
  for (const field of fields) {
    if ('name' in field && field.name === targetName) return true
    if (field.type === 'tabs') {
      for (const tab of field.tabs) {
        if ('name' in tab && tab.name === targetName) return true
        if (hasFieldNamed(tab.fields, targetName)) return true
      }
    }
    if ((field.type === 'row' || field.type === 'collapsible') && hasFieldNamed(field.fields, targetName)) {
      return true
    }
  }
  return false
}

/**
 * Recursively checks whether a collection/global schema contains at least one
 * localized text/textarea/richText field that is not in `skipFields`.
 */
export function hasLocalizedTranslatableFields(
  fields: Field[],
  skipFields: Set<string> = new Set(DEFAULT_SKIP_FIELDS),
  parentLocalized = false,
): boolean {
  for (const field of fields) {
    if (field.type === 'tabs') {
      for (const tab of field.tabs) {
        const tabLocalized = parentLocalized || Boolean('localized' in tab && tab.localized)
        if (hasLocalizedTranslatableFields(tab.fields, skipFields, tabLocalized)) return true
      }
      continue
    }
    if (field.type === 'row' || field.type === 'collapsible') {
      if (hasLocalizedTranslatableFields(field.fields, skipFields, parentLocalized)) return true
      continue
    }
    const name = 'name' in field ? field.name : undefined
    if (!name || skipFields.has(name)) continue
    const fieldLocalized = parentLocalized || Boolean('localized' in field && field.localized)
    if (field.type === 'group') {
      if (hasLocalizedTranslatableFields(field.fields, skipFields, fieldLocalized)) return true
      continue
    }
    if (field.type === 'array') {
      if (hasLocalizedTranslatableFields(field.fields, skipFields, fieldLocalized)) return true
      continue
    }
    if (field.type === 'blocks') {
      for (const block of field.blocks) {
        if (typeof block === 'object' && hasLocalizedTranslatableFields(block.fields, skipFields, fieldLocalized)) {
          return true
        }
      }
      continue
    }
    if (fieldLocalized && isTranslatableField(field, name, skipFields)) {
      return true
    }
  }
  return false
}

function collectField(
  field: Field,
  container: Record<string, unknown>,
  path: string,
  topLevelField: string | null,
  skipFields: Set<string>,
  out: LocalizedEntry[],
): void {
  if (field.type === 'tabs') {
    for (const tab of field.tabs) {
      if ('name' in tab && tab.name) {
        const next = asRecord(container[tab.name])
        if (next) {
          collectFields(
            tab.fields,
            next,
            path ? `${path}.${tab.name}` : tab.name,
            topLevelField ?? tab.name,
            skipFields,
            out,
          )
        }
      } else {
        collectFields(tab.fields, container, path, topLevelField, skipFields, out)
      }
    }
    return
  }
  if (field.type === 'row' || field.type === 'collapsible') {
    collectFields(field.fields, container, path, topLevelField, skipFields, out)
    return
  }

  const name = 'name' in field ? field.name : undefined
  if (!name || skipFields.has(name)) return

  const nextTop = topLevelField ?? name
  const childPath = path ? `${path}.${name}` : name
  const value = container[name]

  if (field.type === 'group') {
    const next = asRecord(value)
    if (next) collectFields(field.fields, next, childPath, nextTop, skipFields, out)
    return
  }
  if (field.type === 'array') {
    if (Array.isArray(value)) {
      value.forEach((row, i) => {
        const r = asRecord(row)
        if (r) collectFields(field.fields, r, `${childPath}[${i}]`, nextTop, skipFields, out)
      })
    }
    return
  }
  if (field.type === 'blocks') {
    if (Array.isArray(value)) {
      value.forEach((row, i) => {
        const r = asRecord(row)
        const blockType = typeof r?.blockType === 'string' ? r.blockType : undefined
        const def = blockType
          ? field.blocks.find((b) => typeof b === 'object' && b.slug === blockType)
          : undefined
        if (r && def) collectFields(def.fields, r, `${childPath}[${i}]`, nextTop, skipFields, out)
      })
    }
    return
  }

  if (!('localized' in field) || !field.localized) return
  if (!isTranslatableField(field, name, skipFields)) return

  const map = asRecord(value)
  if (map) {
    out.push({ path: childPath, topLevelField: nextTop, field, map })
  }
}

export function collectFields(
  fields: Field[],
  container: Record<string, unknown>,
  path: string,
  topLevelField: string | null,
  skipFields: Set<string>,
  out: LocalizedEntry[],
): void {
  for (const field of fields) {
    collectField(field, container, path, topLevelField, skipFields, out)
  }
}

/**
 * Walks every localized text/textarea/richText leaf in a document loaded with `locale: 'all'`.
 */
export function collectLocalizedEntries(
  fields: Field[],
  doc: Record<string, unknown>,
  skipFields: Set<string> = new Set(DEFAULT_SKIP_FIELDS),
): LocalizedEntry[] {
  const out: LocalizedEntry[] = []
  collectFields(fields, doc, '', null, skipFields, out)
  return out
}

/**
 * Ensures required localized fields with at least one non-null value never leave
 * null/undefined in other locales when writing back `locale: 'all'` to PostgreSQL.
 */
export function ensureRequiredLocalizedFallbacks(
  entries: LocalizedEntry[],
  locales: string[],
  fallbackOrder: string[],
): { filled: number; touchedTopLevelFields: string[] } {
  let filled = 0
  const touched = new Set<string>()
  for (const entry of entries) {
    const isRequired = 'required' in entry.field && Boolean(entry.field.required)
    if (!isRequired) continue
    const srcLoc = fallbackOrder.find((loc) => entry.map[loc] != null)
    if (!srcLoc) continue
    const srcVal = entry.map[srcLoc]
    for (const loc of locales) {
      if (entry.map[loc] == null) {
        entry.map[loc] =
          typeof srcVal === 'string' ? srcVal : (JSON.parse(JSON.stringify(srcVal)) as unknown)
        filled += 1
        touched.add(entry.topLevelField)
      }
    }
  }
  return { filled, touchedTopLevelFields: Array.from(touched) }
}

function isSameLocalizedLeaf(prevVal: unknown, nextVal: unknown): boolean {
  const prevEmpty = isEmptyLocalized(prevVal)
  const nextEmpty = isEmptyLocalized(nextVal)
  if (prevEmpty && nextEmpty) return true
  if (prevEmpty !== nextEmpty) return false
  return hashLocalizedValue(prevVal) === hashLocalizedValue(nextVal)
}

function diffFieldPaths(
  field: Field,
  prevContainer: Record<string, unknown> | undefined,
  nextContainer: Record<string, unknown>,
  path: string,
  skipFields: Set<string>,
  out: string[],
): void {
  if (field.type === 'tabs') {
    for (const tab of field.tabs) {
      if ('name' in tab && tab.name) {
        const nextChild = asRecord(nextContainer[tab.name])
        if (!nextChild) continue
        const prevChild = prevContainer ? asRecord(prevContainer[tab.name]) : undefined
        const childPath = path ? `${path}.${tab.name}` : tab.name
        for (const f of tab.fields) {
          diffFieldPaths(f, prevChild, nextChild, childPath, skipFields, out)
        }
      } else {
        for (const f of tab.fields) {
          diffFieldPaths(f, prevContainer, nextContainer, path, skipFields, out)
        }
      }
    }
    return
  }
  if (field.type === 'row' || field.type === 'collapsible') {
    for (const f of field.fields) {
      diffFieldPaths(f, prevContainer, nextContainer, path, skipFields, out)
    }
    return
  }

  const name = 'name' in field ? field.name : undefined
  if (!name || skipFields.has(name)) return

  const childPath = path ? `${path}.${name}` : name
  const nextVal = nextContainer[name]
  const prevVal = prevContainer ? prevContainer[name] : undefined

  if (field.type === 'group') {
    const nextGroup = asRecord(nextVal)
    if (!nextGroup) return
    const prevGroup = asRecord(prevVal)
    for (const f of field.fields) {
      diffFieldPaths(f, prevGroup, nextGroup, childPath, skipFields, out)
    }
    return
  }

  if (field.type === 'array' || field.type === 'blocks') {
    if (!Array.isArray(nextVal)) return
    const prevArr = Array.isArray(prevVal) ? prevVal : []
    const prevById = new Map<string, Record<string, unknown>>()
    for (const item of prevArr) {
      const rec = asRecord(item)
      if (rec && (typeof rec.id === 'string' || typeof rec.id === 'number')) {
        prevById.set(String(rec.id), rec)
      }
    }

    nextVal.forEach((item, i) => {
      const nextRow = asRecord(item)
      if (!nextRow) return
      const rowId =
        typeof nextRow.id === 'string' || typeof nextRow.id === 'number'
          ? String(nextRow.id)
          : undefined
      const prevRow = rowId ? prevById.get(rowId) : asRecord(prevArr[i])

      const childFields =
        field.type === 'array'
          ? field.fields
          : field.blocks.find(
              (b) =>
                typeof b === 'object' &&
                typeof nextRow.blockType === 'string' &&
                b.slug === nextRow.blockType,
            )?.fields

      if (!childFields) return
      for (const f of childFields) {
        diffFieldPaths(f, prevRow, nextRow, `${childPath}[${i}]`, skipFields, out)
      }
    })
    return
  }

  if (!('localized' in field) || !field.localized) return
  if (!isTranslatableField(field, name, skipFields)) return
  if (isEmptyLocalized(nextVal)) return
  if (!isSameLocalizedLeaf(prevVal, nextVal)) {
    out.push(childPath)
  }
}

/**
 * Compares single-locale `previousDoc` and `doc` from Payload's `afterChange` hook
 * and returns the dotted paths of localized translatable fields whose value changed.
 * Array and block rows are matched by `row.id` (falling back to index) so reordering
 * rows without editing text does not trigger false re-translations.
 */
export function diffChangedLocalizedPaths(
  fields: Field[],
  previousDoc: Record<string, unknown> | undefined,
  doc: Record<string, unknown>,
  skipFields: Set<string> = new Set(DEFAULT_SKIP_FIELDS),
): string[] {
  if (!previousDoc) return []
  const out: string[] = []
  for (const field of fields) {
    diffFieldPaths(field, previousDoc, doc, '', skipFields, out)
  }
  return Array.from(new Set(out))
}
