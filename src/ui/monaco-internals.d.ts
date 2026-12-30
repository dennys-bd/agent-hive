// Monaco's own line diff (#668), the one VS Code's diff editor and quick diff run: an internal ESM module of monaco-editor that ships no
// typings, declared here only as far as line-changes.ts uses it. Lines are 1-based, endLineNumberExclusive past the range's last line.
declare module 'monaco-editor/esm/vs/editor/common/diff/defaultLinesDiffComputer/defaultLinesDiffComputer.js' {
  export interface LineRange { readonly startLineNumber: number; readonly endLineNumberExclusive: number }
  export interface LineRangeMapping { readonly original: LineRange; readonly modified: LineRange }
  export interface LinesDiff { readonly changes: readonly LineRangeMapping[]; readonly hitTimeout: boolean }
  export interface LinesDiffOptions { ignoreTrimWhitespace: boolean; maxComputationTimeMs: number; computeMoves: boolean }
  export class DefaultLinesDiffComputer {
    computeDiff(originalLines: string[], modifiedLines: string[], options: LinesDiffOptions): LinesDiff;
  }
}

// Monaco's own indentation and region folding, declared only as far as monaco-markdown.ts uses it. Lines are 1-based and inclusive.
declare module 'monaco-editor/esm/vs/editor/contrib/folding/browser/indentRangeProvider.js' {
  export interface IndentRegions { readonly length: number; getStartLineNumber(index: number): number; getEndLineNumber(index: number): number }
  export function computeRanges(model: import('monaco-editor').editor.ITextModel, offSide: boolean, markers?: { start: RegExp; end: RegExp }): IndentRegions;
}
