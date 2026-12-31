// Lazy monaco bootstrap (dynamically imported by MonacoPreview). Only the
// editor core and the main-thread basic-languages grammars are loaded: the
// worker-backed language services (json/css/html/ts) are deliberately left
// out, so the read-only preview needs no MonacoEnvironment/worker wiring —
// syntax highlighting runs on the main thread via monarch grammars.
import { language as markdown } from 'monaco-editor/esm/vs/basic-languages/markdown/markdown.js'
import 'monaco-editor/esm/vs/basic-languages/monaco.contribution'
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api'

// Retain the built-in Markdown grammar and distinguish its list marker from a heading.
// The keyword prefix preserves the default theme's existing color for both tokens.
const markdownListMarker = String.raw`^\s*([\*\-+:]|\d+\.)\s`
monaco.languages.setMonarchTokensProvider('markdown', {
  ...markdown,
  tokenizer: {
    ...markdown.tokenizer,
    root: markdown.tokenizer.root.map((rule): monaco.languages.IMonarchLanguageRule => {
      if (
        Array.isArray(rule) &&
        rule[0] instanceof RegExp &&
        rule[0].source === markdownListMarker &&
        rule[1] === 'keyword'
      ) {
        return [rule[0], 'keyword.list']
      }
      return rule
    }),
  },
})

monaco.editor.defineTheme('nekode-midnight', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'keyword', foreground: 'c9b8ff' },
    { token: 'keyword.list.md', foreground: 'f7c08a' },
    { token: 'string', foreground: 'a5e3b4' },
    { token: 'number', foreground: 'f7c08a' },
    { token: 'comment', foreground: 'b0b8d8' },
    { token: 'strong.md', foreground: '9bd0ff', fontStyle: '' },
    { token: 'attribute.name', foreground: '8fdbe3' },
  ],
  colors: {
    'editor.foreground': '#e7e9f4',
    'editorLineNumber.foreground': '#9aa0bb',
    'editorLineNumber.activeForeground': '#9aa0bb',
  },
})

export { monaco }
