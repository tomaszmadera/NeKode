// Type shims for monaco's ESM entry points, which ship without .d.ts files.
declare module 'monaco-editor/esm/vs/basic-languages/monaco.contribution'

declare module 'monaco-editor/esm/vs/basic-languages/markdown/markdown.js' {
  export const language: import('monaco-editor').languages.IMonarchLanguage
}
