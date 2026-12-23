# payload-auto-translate

Reusable omnidirectional auto-translation plugin for Payload CMS 3.x.

## Features

- **Omnidirectional**: whichever locale you save becomes the source for translating the other locales.
- **Automatic stale-auto updates**: when the source text changes, untouched machine translations (`auto`) update automatically.
- **Manual-edit protection**: human edits are detected via content hashes in the hidden `translationMeta` JSON field and are never overwritten. Outdated manual edits are surfaced as `manual_outdated` in `/admin/translations`.
- **Full field coverage**: recursively walks `tabs`, `row`, `collapsible`, `group`, `array`, `blocks`, and Lexical `richText` while preserving formatting and outer whitespace on inline spans.
- **Async by default**: debounced post-commit background queue with bounded capacity and in-flight rerun coalescing, plus minimal top-level `locale: 'all'` patching and optimistic `updatedAt` guard.
- **Pluggable providers**: `hubProvider` (Tango.ooo Site Connect hub), `openAICompatibleProvider`, `libreTranslateProvider`, `customProvider`, and `createFallbackProvider`.
- **Admin cockpit & API**: mounts `/api/auto-translate/{report,run,run-batch}`, a localized `/admin/translations` view, and a sidebar navigation link.

## Quick start

```ts
import { autoTranslatePlugin, hubProvider } from 'payload-auto-translate'

export default buildConfig({
  plugins: [
    autoTranslatePlugin({
      provider: hubProvider({
        baseUrl: process.env.TANGO_OOO_API_BASE || 'https://tango.ooo',
        token: process.env.TANGO_OOO_SITE_TOKEN || '',
      }),
      mode: 'async',
      updateStaleAuto: true,
      adminViewPath: '/translations',
      adminLanguage: 'en',
      translationContext: {
        siteName: 'My Tango Site',
        glossary: ['milonga', 'practica', 'tanda', 'vals'],
      },
    }),
  ],
})
```

Then regenerate Payload types and admin import map:

```bash
pnpm payload generate:types --disable-transpile
pnpm payload generate:importmap --disable-transpile
```

Set `AUTO_TRANSLATE_DISABLED=1` inside seed scripts to skip automatic translation during seeding.
