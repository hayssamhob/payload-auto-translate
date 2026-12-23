'use client'

import React from 'react'
import type { AdminLanguage } from '../types.js'

export interface TranslationsNavLinkProps {
  adminViewPath?: string
  language?: AdminLanguage
}

const LABELS: Record<AdminLanguage, string> = {
  en: 'Translations',
  fr: 'Traductions',
  es: 'Traducciones',
}

export const TranslationsNavLink: React.FC<TranslationsNavLinkProps> = ({
  adminViewPath = '/translations',
  language = 'en',
}) => {
  const path = adminViewPath.startsWith('/') ? adminViewPath : `/${adminViewPath}`
  const href = `/admin${path}`
  const label = LABELS[language] || LABELS.en

  return (
    <div style={{ padding: '8px 0 4px' }}>
      <a
        href={href}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          padding: '8px 10px',
          borderRadius: 6,
          textDecoration: 'none',
          fontSize: 13,
          fontWeight: 600,
          color: 'var(--theme-text, #f5f0e6)',
          background: 'var(--theme-elevation-100, rgba(255,255,255,0.06))',
          border: '1px solid var(--theme-elevation-200, rgba(255,255,255,0.12))',
        }}
      >
        <span>{label}</span>
        <span aria-hidden="true" style={{ fontSize: 11, opacity: 0.7 }}>
          →
        </span>
      </a>
    </div>
  )
}

export default TranslationsNavLink
