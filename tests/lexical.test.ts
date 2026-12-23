import { describe, expect, it } from 'vitest'
import {
  collectLexicalTexts,
  hashLocalizedValue,
  isEmptyLocalized,
  preserveOuterWhitespace,
  sanitizeNoEmDash,
  withTranslatedLexical,
} from '../src/lexical.js'

const sampleDoc = {
  root: {
    type: 'root',
    children: [
      {
        type: 'paragraph',
        children: [
          { type: 'text', text: 'Bienvenue à ', format: 0, version: 1 },
          { type: 'text', text: 'Casa Tango Club', format: 1, version: 1 },
        ],
      },
      {
        type: 'paragraph',
        children: [{ type: 'text', text: '   ', format: 0, version: 1 }],
      },
      {
        type: 'paragraph',
        children: [{ type: 'text', text: 'Une soirée inoubliable.', format: 0, version: 1 }],
      },
    ],
  },
}

describe('lexical helpers', () => {
  it('collects non-whitespace text nodes across root and nested children', () => {
    expect(collectLexicalTexts(sampleDoc)).toEqual([
      'Bienvenue à ',
      'Casa Tango Club',
      'Une soirée inoubliable.',
    ])
    expect(isEmptyLocalized(sampleDoc)).toBe(false)
    expect(
      isEmptyLocalized({
        root: { type: 'root', children: [{ type: 'paragraph', children: [{ type: 'text', text: '   ' }] }] },
      }),
    ).toBe(true)
    expect(isEmptyLocalized(null)).toBe(true)
  })

  it('preserves bold formatting and outer whitespace around translated inline spans', () => {
    const next = withTranslatedLexical(sampleDoc, [
      'Welcome to',
      'Casa Tango Club',
      'An unforgettable night.',
    ]) as typeof sampleDoc

    expect(collectLexicalTexts(next)).toEqual([
      'Welcome to ',
      'Casa Tango Club',
      'An unforgettable night.',
    ])
    expect(next.root.children[0].children[1].format).toBe(1)
    expect(collectLexicalTexts(sampleDoc)[0]).toBe('Bienvenue à ')
  })

  it('preserves outer whitespace and strips U+2014 em dashes', () => {
    expect(preserveOuterWhitespace(' Hello ', 'Bonjour')).toBe(' Bonjour ')
    expect(sanitizeNoEmDash('Tango \u2014 Vals')).toBe('Tango, Vals')
    expect(hashLocalizedValue('Hello')).toHaveLength(12)
  })
})
