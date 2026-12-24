import type { Field } from 'payload'
import { describe, expect, it } from 'vitest'
import { hashLocalizedValue } from '../src/lexical.js'
import { classifyDocumentTranslations, planDocumentTranslations } from '../src/planner.js'
import {
  collectLocalizedEntries,
  diffChangedLocalizedPaths,
  ensureRequiredLocalizedFallbacks,
  hasLocalizedTranslatableFields,
} from '../src/walker.js'

const sampleFields: Field[] = [
  { name: 'slug', type: 'text', localized: true },
  { name: 'title', type: 'text', required: true, localized: true },
  {
    type: 'tabs',
    tabs: [
      {
        label: 'Content',
        fields: [
          {
            name: 'summary',
            type: 'textarea',
            localized: true,
          },
          {
            name: 'layout',
            type: 'blocks',
            blocks: [
              {
                slug: 'hero',
                fields: [{ name: 'heading', type: 'text', localized: true }],
              },
            ],
          },
        ],
      },
      {
        name: 'seo',
        fields: [{ name: 'metaTitle', type: 'text', localized: true }],
      },
    ],
  },
]

describe('walker & planner state machine', () => {
  it('detects localized translatable fields and skips technical field names like slug', () => {
    expect(hasLocalizedTranslatableFields(sampleFields)).toBe(true)
    expect(hasLocalizedTranslatableFields([{ name: 'slug', type: 'text', localized: true }])).toBe(false)
  })

  it('walks tabs, named tabs, groups, and blocks while skipping slug', () => {
    const doc = {
      slug: { fr: 'test', en: 'test', es: 'test' },
      title: { fr: 'Soirée Tango', en: '', es: '' },
      summary: { fr: 'Une milonga conviviale.' },
      layout: [{ blockType: 'hero', heading: { fr: 'Bienvenue', en: 'Welcome' } }],
      seo: { metaTitle: { fr: 'SEO FR' } },
    }
    const entries = collectLocalizedEntries(sampleFields, doc)
    expect(entries.map((e) => e.path)).toEqual([
      'title',
      'summary',
      'layout[0].heading',
      'seo.metaTitle',
    ])
    expect(entries.map((e) => e.topLevelField)).toEqual([
      'title',
      'summary',
      'layout',
      'seo',
    ])
  })

  it('plans missing translations and updates stale_auto while protecting manual edits', () => {
    const oldFr = 'Cours de tango tous les mardis'
    const newFr = 'Cours de tango tous les mercredis'
    const autoEn = 'Tango class every Tuesday'
    const manualEs = 'Clases de tango (editado a mano)'

    const doc = {
      title: { fr: newFr, en: autoEn, es: manualEs },
      translationMeta: [
        {
          p: 'title',
          t: 'en',
          h: hashLocalizedValue(autoEn),
          s: 'fr',
          sh: hashLocalizedValue(oldFr),
          manual: false,
        },
        {
          p: 'title',
          t: 'es',
          h: hashLocalizedValue('Clase de tango todos los martes'),
          s: 'fr',
          sh: hashLocalizedValue(oldFr),
          manual: false,
        },
      ],
    }

    const plan = planDocumentTranslations({
      fields: sampleFields,
      doc,
      locales: ['fr', 'en', 'es'],
      defaultSourceLocale: 'fr',
      preferredSourceLocale: 'fr',
      updateStaleAuto: true,
    })

    expect(plan.jobs).toHaveLength(1)
    expect(plan.jobs[0].targetLocale).toBe('en')
    expect(plan.jobs[0].reason).toBe('stale_auto')
    expect(plan.nextMeta.find((m) => m.t === 'es')?.manual).toBe(true)

    const report = classifyDocumentTranslations({
      fields: sampleFields,
      doc,
      locales: ['fr', 'en', 'es'],
      defaultSourceLocale: 'fr',
    })
    expect(report.find((r) => r.targetLocale === 'en')?.status).toBe('stale_auto')
    expect(report.find((r) => r.targetLocale === 'es')?.status).toBe('manual_outdated')
  })

  it('keeps editing a target locale as manual without overwriting the source or sibling locales', () => {
    const doc = {
      title: { fr: 'Soirée Milonga', en: 'Milonga Evening (human edit)', es: 'Noche de Milonga' },
      translationMeta: [
        {
          p: 'title',
          t: 'en',
          h: hashLocalizedValue('Milonga Night'),
          s: 'fr',
          sh: hashLocalizedValue('Soirée Milonga'),
        },
        {
          p: 'title',
          t: 'es',
          h: hashLocalizedValue('Noche de Milonga'),
          s: 'fr',
          sh: hashLocalizedValue('Soirée Milonga'),
        },
      ],
    }

    const plan = planDocumentTranslations({
      fields: sampleFields,
      doc,
      locales: ['fr', 'en', 'es'],
      defaultSourceLocale: 'fr',
      preferredSourceLocale: 'en',
    })

    expect(plan.jobs).toHaveLength(0)
    expect(plan.metaChanged).toBe(true)
    expect(plan.nextMeta.find((m) => m.t === 'en')?.manual).toBe(true)
  })

  it('keeps legacy { p, t, h } entries valid as auto without falsely flagging stale', () => {
    const doc = {
      title: { fr: 'Soirée Tango', en: 'Tango Night', es: 'Noche de Tango' },
      translationMeta: [
        { p: 'title', t: 'en', h: hashLocalizedValue('Tango Night') },
        { p: 'title', t: 'es', h: hashLocalizedValue('Noche de Tango') },
      ],
    }
    const plan = planDocumentTranslations({
      fields: sampleFields,
      doc,
      locales: ['fr', 'en', 'es'],
      defaultSourceLocale: 'fr',
      preferredSourceLocale: 'fr',
    })
    expect(plan.jobs).toHaveLength(0)
    const report = classifyDocumentTranslations({
      fields: sampleFields,
      doc,
      locales: ['fr', 'en', 'es'],
      defaultSourceLocale: 'fr',
    })
    expect(report.every((r) => r.status === 'auto')).toBe(true)
  })

  it('skips single-word proper nouns when checking identical phrase copies', () => {
    const doc = {
      title: { fr: 'Casablanca', en: 'Casablanca', es: 'Casablanca' },
    }
    const plan = planDocumentTranslations({
      fields: sampleFields,
      doc,
      locales: ['fr', 'en', 'es'],
      defaultSourceLocale: 'fr',
      preferredSourceLocale: 'fr',
    })
    expect(plan.jobs).toHaveLength(0)
  })

  it('fills null/undefined required localized fields with a safe fallback copy', () => {
    const doc = { title: { fr: 'Titre', en: null, es: undefined } }
    const entries = collectLocalizedEntries(sampleFields, doc)
    const res = ensureRequiredLocalizedFallbacks(entries, ['fr', 'en', 'es'], ['fr', 'en', 'es'])
    expect(res.filled).toBe(2)
    expect(res.touchedTopLevelFields).toEqual(['title'])
    expect(doc.title.en).toBe('Titre')
    expect(doc.title.es).toBe('Titre')
  })

  it('propagates edits on untracked pre-existing navbar rows via changedPaths without touching sibling rows', () => {
    const navFields: Field[] = [
      {
        name: 'headerLinks',
        type: 'array',
        fields: [
          { name: 'label', type: 'text', required: true, localized: true },
          { name: 'href', type: 'text', required: true },
        ],
      },
    ]
    const prevEn = {
      headerLinks: [
        { id: 'r1', href: '/agenda', label: 'Agenda' },
        { id: 'r2', href: '/music', label: 'Music' },
        { id: 'r3', href: '/mastery', label: 'Memories & Videos' },
      ],
    }
    const nextEn = {
      headerLinks: [
        { id: 'r1', href: '/agenda', label: 'Agenda' },
        { id: 'r2', href: '/music', label: 'Music' },
        { id: 'r3', href: '/mastery', label: 'Mastery' },
      ],
    }
    const changed = diffChangedLocalizedPaths(navFields, prevEn, nextEn)
    expect(changed).toEqual(['headerLinks[2].label'])

    const fullDoc = {
      headerLinks: [
        { id: 'r1', href: '/agenda', label: { en: 'Agenda', fr: 'Agenda', es: 'Agenda' } },
        { id: 'r2', href: '/music', label: { en: 'Music', fr: 'Répertoire', es: 'Repertorio' } },
        {
          id: 'r3',
          href: '/mastery',
          label: { en: 'Mastery', fr: 'Vidéos & Mémoires', es: 'Recuerdos y Videos' },
        },
      ],
    }
    const plan = planDocumentTranslations({
      fields: navFields,
      doc: fullDoc,
      locales: ['en', 'fr', 'es'],
      defaultSourceLocale: 'en',
      preferredSourceLocale: 'en',
      changedPaths: new Set(changed),
    })

    expect(plan.jobs.map((j) => `${j.entry.path}:${j.targetLocale}:${j.reason}`)).toEqual([
      'headerLinks[2].label:fr:source_edited',
      'headerLinks[2].label:es:source_edited',
    ])
  })

  it('produces zero changedPaths when array rows are reordered without changing text', () => {
    const navFields: Field[] = [
      {
        name: 'headerLinks',
        type: 'array',
        fields: [{ name: 'label', type: 'text', localized: true }],
      },
    ]
    const prev = {
      headerLinks: [
        { id: 'a', label: 'Agenda' },
        { id: 'b', label: 'Music' },
      ],
    }
    const reordered = {
      headerLinks: [
        { id: 'b', label: 'Music' },
        { id: 'a', label: 'Agenda' },
      ],
    }
    expect(diffChangedLocalizedPaths(navFields, prev, reordered)).toEqual([])
  })

  it('still protects explicit manual:true overrides even when changedPaths includes the field', () => {
    const doc = {
      title: { en: 'New Title', fr: 'Traduction manuelle', es: 'Título anterior' },
      translationMeta: [
        {
          p: 'title',
          t: 'fr',
          h: hashLocalizedValue('Old auto'),
          s: 'en',
          sh: hashLocalizedValue('Old Title'),
          manual: true,
        },
      ],
    }
    const plan = planDocumentTranslations({
      fields: sampleFields,
      doc,
      locales: ['en', 'fr', 'es'],
      defaultSourceLocale: 'en',
      preferredSourceLocale: 'en',
      changedPaths: new Set(['title']),
    })
    expect(plan.jobs.map((j) => `${j.targetLocale}:${j.reason}`)).toEqual(['es:source_edited'])
  })
})
