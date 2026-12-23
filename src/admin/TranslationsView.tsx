'use client'

import React, { useCallback, useEffect, useState } from 'react'
import type {
  AdminLanguage,
  DocTranslationReportRow,
  FieldTranslationStatus,
  SectionTranslationReport,
  TranslationReportResponse,
} from '../types.js'

export interface TranslationsViewProps {
  apiBasePath?: string
  language?: AdminLanguage
}

const COPY: Record<
  AdminLanguage,
  {
    title: string
    back: string
    loading: string
    errorPrefix: string
    engineActive: string
    engineInactive: string
    allSections: string
    translateOne: string
    translating: string
    translateBatch: string
    batchRunning: string
    loadMore: string
    emptyFiltered: string
    statuses: Record<FieldTranslationStatus, string>
  }
> = {
  en: {
    title: 'Translations',
    back: '← Back to Admin',
    loading: 'Loading translation report...',
    errorPrefix: 'Error',
    engineActive: 'Engine active',
    engineInactive: 'Engine not configured',
    allSections: 'All sections',
    translateOne: 'Translate',
    translating: 'Translating...',
    translateBatch: 'Translate batch',
    batchRunning: 'Translating batch...',
    loadMore: 'Load more',
    emptyFiltered: 'No fields match the selected filters.',
    statuses: {
      missing: 'Missing',
      stale_auto: 'Outdated auto',
      manual_outdated: 'Source updated',
      manual: 'Manual',
      auto: 'Auto',
    },
  },
  fr: {
    title: 'Traductions',
    back: '← Retour Admin',
    loading: 'Chargement du rapport de traduction...',
    errorPrefix: 'Erreur',
    engineActive: 'Moteur actif',
    engineInactive: 'Moteur non configuré',
    allSections: 'Toutes les sections',
    translateOne: 'Traduire',
    translating: 'Traduction...',
    translateBatch: 'Traduire le lot',
    batchRunning: 'Traduction du lot...',
    loadMore: 'Charger plus',
    emptyFiltered: 'Aucun champ ne correspond aux filtres sélectionnés.',
    statuses: {
      missing: 'Manquant',
      stale_auto: 'Auto obsolète',
      manual_outdated: 'À relire',
      manual: 'Manuel',
      auto: 'Auto',
    },
  },
  es: {
    title: 'Traducciones',
    back: '← Volver al Admin',
    loading: 'Cargando informe de traducciones...',
    errorPrefix: 'Error',
    engineActive: 'Motor activo',
    engineInactive: 'Motor no configurado',
    allSections: 'Todas las secciones',
    translateOne: 'Traducir',
    translating: 'Traduciendo...',
    translateBatch: 'Traducir lote',
    batchRunning: 'Traduciendo lote...',
    loadMore: 'Cargar más',
    emptyFiltered: 'Ningún campo coincide con los filtros seleccionados.',
    statuses: {
      missing: 'Faltante',
      stale_auto: 'Auto desactualizado',
      manual_outdated: 'Revisar',
      manual: 'Manual',
      auto: 'Auto',
    },
  },
}

const STATUS_STYLE: Record<FieldTranslationStatus, { bg: string; fg: string }> = {
  missing: { bg: 'rgba(220,38,38,0.14)', fg: '#ef4444' },
  stale_auto: { bg: 'rgba(217,119,6,0.16)', fg: '#f59e0b' },
  manual_outdated: { bg: 'rgba(168,85,247,0.16)', fg: '#c084fc' },
  manual: { bg: 'rgba(37,99,235,0.16)', fg: '#60a5fa' },
  auto: { bg: 'rgba(5,150,105,0.16)', fg: '#34d399' },
}

const ALL_STATUSES: FieldTranslationStatus[] = [
  'missing',
  'stale_auto',
  'manual_outdated',
  'manual',
  'auto',
]

export const TranslationsView: React.FC<TranslationsViewProps> = ({
  apiBasePath = '/auto-translate',
  language = 'en',
}) => {
  const t = COPY[language] || COPY.en
  const apiRoot = `/api${apiBasePath.startsWith('/') ? apiBasePath : `/${apiBasePath}`}`.replace(/\/+$/, '')

  const [report, setReport] = useState<TranslationReportResponse | null>(null)
  const [sectionOptions, setSectionOptions] = useState<
    Array<{ slug: string; label: string; totalDocs: number }>
  >([])
  const [error, setError] = useState<string | null>(null)
  const [selectedSlug, setSelectedSlug] = useState<string>('')
  const [busyDoc, setBusyDoc] = useState<string | null>(null)
  const [busyBatch, setBusyBatch] = useState<string | null>(null)
  const [batchProgress, setBatchProgress] = useState<string | null>(null)
  const [show, setShow] = useState<Record<FieldTranslationStatus, boolean>>({
    missing: true,
    stale_auto: true,
    manual_outdated: true,
    manual: true,
    auto: false,
  })

  const loadReport = useCallback(
    async (opts?: { slug?: string; page?: number; append?: boolean }) => {
      const qs = new URLSearchParams()
      if (opts?.slug) qs.set('slug', opts.slug)
      if (opts?.page && opts.page > 1) qs.set('page', String(opts.page))
      const url = `${apiRoot}/report${qs.toString() ? `?${qs.toString()}` : ''}`
      const res = await fetch(url, { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)

      if (opts?.append && opts?.slug) {
        const nextSec = (data as TranslationReportResponse).sections[0]
        if (!nextSec) return
        setReport((prev) => {
          if (!prev) return data
          return {
            ...prev,
            sections: prev.sections.map((s) =>
              s.slug === nextSec.slug
                ? {
                    ...nextSec,
                    docs: [...s.docs, ...nextSec.docs],
                  }
                : s,
            ),
          }
        })
      } else {
        setReport(data)
        if (!opts?.slug && Array.isArray((data as TranslationReportResponse).sections)) {
          setSectionOptions(
            (data as TranslationReportResponse).sections.map((s) => ({
              slug: s.slug,
              label: s.label,
              totalDocs: s.totalDocs,
            })),
          )
        }
      }
    },
    [apiRoot],
  )

  useEffect(() => {
    setError(null)
    void loadReport({ slug: selectedSlug || undefined }).catch((e: unknown) =>
      setError(e instanceof Error ? e.message : String(e)),
    )
  }, [loadReport, selectedSlug])

  const translateOne = async (sec: SectionTranslationReport, doc: DocTranslationReportRow) => {
    const key = `${sec.slug}:${doc.id}`
    setBusyDoc(key)
    setError(null)
    try {
      const res = await fetch(`${apiRoot}/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: sec.kind, slug: sec.slug, id: doc.id }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      await loadReport({ slug: selectedSlug || undefined })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyDoc(null)
    }
  }

  const translateBatch = async (sec: SectionTranslationReport) => {
    setBusyBatch(sec.slug)
    setBatchProgress('0')
    setError(null)
    let totalTranslated = 0
    try {
      for (let i = 0; i < 40; i += 1) {
        const res = await fetch(`${apiRoot}/run-batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind: sec.kind, slug: sec.slug, batchSize: 5 }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
        totalTranslated += Number(data.translatedFields || 0)
        setBatchProgress(`${totalTranslated} (${data.remaining ?? 0})`)
        if (!data.processed || !data.remaining) break
      }
      await loadReport({ slug: selectedSlug || undefined })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyBatch(null)
      setBatchProgress(null)
    }
  }

  if (!report && !error) {
    return <div style={{ padding: 24, fontSize: 14 }}>{t.loading}</div>
  }

  const counts: Record<FieldTranslationStatus, number> = {
    missing: 0,
    stale_auto: 0,
    manual_outdated: 0,
    manual: 0,
    auto: 0,
  }
  for (const s of report?.sections || []) {
    for (const d of s.docs) {
      for (const f of d.fields) counts[f.status] += 1
    }
  }

  const visibleSections = (report?.sections || [])
    .map((sec) => {
      const pendingInSection = sec.docs.reduce(
        (acc, d) =>
          acc + d.fields.filter((f) => f.status === 'missing' || f.status === 'stale_auto').length,
        0,
      )
      const filteredDocs = sec.docs
        .map((d) => ({ ...d, fields: d.fields.filter((f) => show[f.status]) }))
        .filter((d) => d.fields.length > 0)
      return { sec, pendingInSection, filteredDocs }
    })
    .filter((item) => item.filteredDocs.length > 0 || item.pendingInSection > 0)

  return (
    <div style={{ padding: '24px 28px', maxWidth: 1120, margin: '0 auto' }}>
      <div style={{ marginBottom: 14 }}>
        <a
          href="/admin"
          style={{
            fontSize: 13,
            textDecoration: 'none',
            color: 'var(--theme-elevation-600, #9ca3af)',
          }}
        >
          {t.back}
        </a>
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
          marginBottom: 18,
        }}
      >
        <div>
          <h1 style={{ fontSize: 24, fontWeight: 700, margin: '0 0 4px' }}>{t.title}</h1>
          {report && (
            <p style={{ fontSize: 13, opacity: 0.7, margin: 0 }}>
              {report.locales.join(' / ').toUpperCase()} ·{' '}
              {report.engine ? `${t.engineActive} (${report.providerName})` : t.engineInactive}
            </p>
          )}
        </div>

        {report && sectionOptions.length > 1 && (
          <select
            value={selectedSlug}
            onChange={(e) => setSelectedSlug(e.target.value)}
            style={{
              background: 'var(--theme-elevation-100, #1f2937)',
              color: 'var(--theme-text, #f9fafb)',
              border: '1px solid var(--theme-elevation-200, #374151)',
              borderRadius: 6,
              padding: '6px 12px',
              fontSize: 13,
            }}
          >
            <option value="">{t.allSections}</option>
            {sectionOptions.map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.label} ({s.totalDocs})
              </option>
            ))}
          </select>
        )}
      </div>

      {error && (
        <div
          style={{
            padding: '10px 14px',
            marginBottom: 16,
            borderRadius: 8,
            background: 'rgba(220,38,38,0.14)',
            border: '1px solid rgba(220,38,38,0.35)',
            color: '#f87171',
            fontSize: 13,
          }}
        >
          {t.errorPrefix}: {error}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 22, flexWrap: 'wrap' }}>
        {ALL_STATUSES.map((k) => {
          const active = show[k]
          return (
            <button
              key={k}
              type="button"
              onClick={() => setShow((prev) => ({ ...prev, [k]: !prev[k] }))}
              style={{
                border: `1px solid ${active ? STATUS_STYLE[k].fg : 'var(--theme-elevation-200, #4b5563)'}`,
                background: active ? STATUS_STYLE[k].bg : 'transparent',
                color: active ? STATUS_STYLE[k].fg : 'inherit',
                borderRadius: 999,
                padding: '5px 14px',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {t.statuses[k]} · {counts[k]}
            </button>
          )
        })}
      </div>

      {visibleSections.length === 0 && (
        <p style={{ fontSize: 14, opacity: 0.65 }}>{t.emptyFiltered}</p>
      )}

      {visibleSections.map(({ sec, pendingInSection, filteredDocs }) => (
        <section key={`${sec.kind}:${sec.slug}`} style={{ marginBottom: 28 }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              marginBottom: 10,
              flexWrap: 'wrap',
            }}
          >
            <h2 style={{ fontSize: 16, fontWeight: 600, margin: 0 }}>
              {sec.label}{' '}
              <span style={{ fontSize: 12, opacity: 0.6, fontWeight: 400 }}>
                ({sec.docs.length}/{sec.totalDocs})
              </span>
            </h2>
            {report?.engine && pendingInSection > 0 && (
              <button
                type="button"
                disabled={busyBatch === sec.slug}
                onClick={() => void translateBatch(sec)}
                style={{
                  background: 'var(--theme-elevation-800, #f3f4f6)',
                  color: 'var(--theme-elevation-0, #111827)',
                  border: 0,
                  borderRadius: 6,
                  padding: '6px 14px',
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {busyBatch === sec.slug
                  ? `${t.batchRunning} ${batchProgress ?? ''}`
                  : `${t.translateBatch} (${pendingInSection})`}
              </button>
            )}
          </div>

          <div style={{ display: 'grid', gap: 10 }}>
            {filteredDocs.map((doc) => {
              const key = `${sec.slug}:${doc.id}`
              const needsWork = doc.fields.filter(
                (f) => f.status === 'missing' || f.status === 'stale_auto',
              ).length
              return (
                <div
                  key={doc.id}
                  style={{
                    background: 'var(--theme-elevation-100, rgba(255,255,255,0.03))',
                    border: '1px solid var(--theme-elevation-200, rgba(255,255,255,0.1))',
                    borderRadius: 8,
                    padding: '12px 16px',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                      marginBottom: 8,
                    }}
                  >
                    <a href={doc.editHref} style={{ fontWeight: 600, fontSize: 14 }}>
                      {doc.title}
                    </a>
                    {report?.engine && needsWork > 0 && (
                      <button
                        type="button"
                        disabled={busyDoc === key}
                        onClick={() => void translateOne(sec, doc)}
                        style={{
                          background: 'var(--theme-elevation-800, #f3f4f6)',
                          color: 'var(--theme-elevation-0, #111827)',
                          border: 0,
                          borderRadius: 6,
                          padding: '4px 12px',
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {busyDoc === key ? t.translating : `${t.translateOne} (${needsWork})`}
                      </button>
                    )}
                  </div>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <tbody>
                      {doc.fields.map((f) => (
                        <tr
                          key={`${f.path}:${f.targetLocale}`}
                          style={{ borderTop: '1px solid var(--theme-elevation-150, rgba(255,255,255,0.08))' }}
                        >
                          <td
                            title={f.sourcePreview}
                            style={{ padding: '6px 8px 6px 0', fontFamily: 'monospace', opacity: 0.8 }}
                          >
                            {f.path}
                          </td>
                          <td
                            style={{
                              padding: '6px 8px',
                              width: 78,
                              textTransform: 'uppercase',
                              fontSize: 11,
                              opacity: 0.75,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {f.sourceLocale} → {f.targetLocale}
                          </td>
                          <td style={{ padding: '6px 0', width: 130, textAlign: 'right' }}>
                            <span
                              style={{
                                background: STATUS_STYLE[f.status].bg,
                                color: STATUS_STYLE[f.status].fg,
                                borderRadius: 999,
                                padding: '2px 10px',
                                fontSize: 11,
                                fontWeight: 600,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {t.statuses[f.status]}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            })}
          </div>

          {sec.hasMore && (
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                onClick={() => void loadReport({ slug: sec.slug, page: sec.page + 1, append: true })}
                style={{
                  background: 'transparent',
                  color: 'inherit',
                  border: '1px solid var(--theme-elevation-200, #4b5563)',
                  borderRadius: 6,
                  padding: '6px 14px',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {t.loadMore}
              </button>
            </div>
          )}
        </section>
      ))}
    </div>
  )
}

export default TranslationsView
