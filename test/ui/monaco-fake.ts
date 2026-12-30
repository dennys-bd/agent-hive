// A Monaco for jsdom (#717): the models and the editor editor-models.ts and EditorPane.tsx touch, nothing drawn. A test file mocks the setup
// module with it: vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule)
import { attachGutterMarks } from '@/lib/gutter-marks';
type Listener = () => void;
interface Position { lineNumber: number; column: number }
/** A view zone as the peek adds it (#668): appended to the editor's host while it stands, so a test can query it. */
export interface FakeZone { afterLineNumber: number; heightInLines?: number; domNode: HTMLElement }
type KeyListener = (event: { browserEvent: KeyboardEvent }) => void;
const LINE_BREAK = /\r\n|\r|\n/;
let zoneCount = 0;
const GUTTER_GLYPH_MARGIN = 2; // monaco.editor.MouseTargetType's
const GUTTER_LINE_DECORATIONS = 4; // monaco.editor.MouseTargetType's
/** A decoration as the marks set it (#668). */
export interface FakeDecoration { range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }; options: { glyphMarginClassName?: string; linesDecorationsClassName?: string; className?: string; inlineClassName?: string; isWholeLine?: boolean } }
type MouseListener = (event: { target: { type: number; position: Position | null; element: HTMLElement | null; detail: { offsetX: number } } }) => void;
/** A selection as Monaco's cursor event carries it (#331). */
export interface FakeSelection { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }
type SelectionListener = (event: { selection: FakeSelection }) => void;
type PositionListener = (event: { position: Position }) => void;

export const registered: { kind: string; language: string; provider: unknown }[] = [];
export const markers: { model: FakeModel; owner: string; list: unknown[] }[] = [];
const register = (kind: string) => (language: string, provider: unknown) => { registered.push({ kind, language, provider }); return { dispose: () => undefined }; };

export class FakeModel {
  static all: FakeModel[] = [];
  language: string;
  readonly uri = { toString: () => `inmemory://model/${FakeModel.all.length}` };
  disposed = false;
  private value: string;
  private readonly hasBom: boolean; // Monaco keeps a leading BOM apart from the text and returns it only on getValue(eol, true)
  private versionId = 1;
  private listeners: Listener[] = [];

  constructor(text: string, language: string) {
    this.hasBom = text.startsWith('\uFEFF');
    this.value = this.hasBom ? text.slice(1) : text;
    this.language = language;
    FakeModel.all.push(this);
  }

  getValue(_eol?: unknown, preserveBom = false): string { return preserveBom && this.hasBom ? `\uFEFF${this.value}` : this.value; }
  getLanguageId(): string { return this.language; }
  getWordUntilPosition(): { startColumn: number; endColumn: number } { return { startColumn: 1, endColumn: 1 }; }
  getAlternativeVersionId(): number { return this.versionId; }
  getFullModelRange(): { startLineNumber: number } { return { startLineNumber: 1 }; }
  getLineCount(): number { return this.value.split(LINE_BREAK).length; }
  getLineContent(line: number): string { return this.value.split(LINE_BREAK)[line - 1] ?? ''; }
  getLineMaxColumn(line: number): number { return (this.value.split(LINE_BREAK)[line - 1] ?? '').length + 1; }
  getEOL(): string { return '\n'; }
  /** A case-insensitive search, one match a line at most (#1233). */
  findMatches(query: string, _scope?: unknown, isRegex = false): { range: { startLineNumber: number; endLineNumber: number } }[] {
    if (query === '') return [];
    const isMatch = (line: string): boolean => (isRegex ? new RegExp(query, 'i').test(line) : line.toLowerCase().includes(query.toLowerCase()));
    return this.value.split(LINE_BREAK).flatMap((line, i) => (isMatch(line) ? [{ range: { startLineNumber: i + 1, endLineNumber: i + 1 } }] : []));
  }
  pushEditOperations(_before: unknown, edits: { text: string }[]): null {
    this.set(edits[0].text);
    return null;
  }
  onDidChangeContent(listener: Listener): { dispose(): void } {
    this.listeners = [...this.listeners, listener];
    return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== listener); } };
  }
  dispose(): void { this.disposed = true; }
  /** What typing in the editor does: new text, a new version id. */
  type(text: string): void { this.set(text); }
  setValue(text: string): void { this.set(text); }

  private set(text: string): void {
    this.value = text;
    this.versionId += 1;
    for (const listener of this.listeners) listener();
  }
}

// Monaco's EditorOption.lineHeight, and the line height the fake editor answers for it
const LINE_HEIGHT_OPTION = 75;
export const FAKE_LINE_HEIGHT = 18;

const WORD_SEPARATORS_OPTION = 132; // Monaco's EditorOption.wordSeparators
interface FindChange { isRevealed: boolean; isReplaceRevealed: boolean }
/** Monaco's find controller (#1233): its state, what start was called with, and `set`, what the widget does to the state. */
export class FakeFind {
  starts: { seedSearchStringFromSelection: string; shouldFocus: number }[] = [];
  private listeners: ((change: FindChange) => void)[] = [];
  private readonly state = {
    searchString: '', isRegex: false, matchCase: false, wholeWord: false, searchScope: null, matchesPosition: 0, isRevealed: false, isReplaceRevealed: false, loop: true,
    onFindReplaceStateChange: (listener: (change: FindChange) => void): { dispose(): void } => {
      this.listeners = [...this.listeners, listener];
      return { dispose: () => { this.listeners = this.listeners.filter((l) => l !== listener); } };
    },
  };
  getState(): typeof this.state { return this.state; }
  async start(options: { seedSearchStringFromSelection: string; shouldFocus: number }): Promise<void> { this.starts = [...this.starts, options]; }
  set(change: Partial<{ searchString: string; isRegex: boolean; matchesPosition: number; isRevealed: boolean; isReplaceRevealed: boolean }>): void {
    Object.assign(this.state, change);
    for (const listener of this.listeners) listener({ isRevealed: 'isRevealed' in change, isReplaceRevealed: 'isReplaceRevealed' in change });
  }
}

export class FakeEditor {
  static all: FakeEditor[] = [];
  readonly host: HTMLElement;
  readonly model: FakeModel;
  readonly onSave: () => void;
  readonly onSaveUnformatted: () => void;
  fontFamily: string;
  position?: Position;
  disposed = false;
  private zones = new Map<string, FakeZone>();
  private keys: KeyListener[] = [];
  private ends: Listener[] = [];
  // one list per decorations collection: the template's marks and a jump's paint stand together (#982)
  private marks: { list: FakeDecoration[] }[] = [];
  get decorations(): FakeDecoration[] { return this.marks.flatMap((collection) => collection.list); }
  selection?: FakeSelection; // #982: the last selection, set from outside, made by the user or left by a move
  private mouse: MouseListener[] = [];
  private selecting: SelectionListener[] = [];
  private moving: PositionListener[] = [];
  hiddenAreas: { startLineNumber: number; endLineNumber: number }[] = [];
  readOnly = false;

  constructor(host: HTMLElement, model: FakeModel, onSave: () => void, fontFamily: string, onSaveUnformatted: () => void = () => undefined) {
    this.host = host;
    this.model = model;
    this.onSave = onSave;
    this.onSaveUnformatted = onSaveUnformatted;
    this.fontFamily = fontFamily;
    FakeEditor.all.push(this);
  }

  saveViewState(): { scrollTop: number } { return { scrollTop: 40 }; }
  restoreViewState(_state: unknown): void {}
  setPosition(position: Position): void {
    this.position = position;
    for (const listener of this.moving) listener({ position }); // Monaco reports its own moves too (#492)
    // #982: a move collapses Monaco's selection, and its selection event reports that
    this.select({ startLineNumber: position.lineNumber, startColumn: position.column, endLineNumber: position.lineNumber, endColumn: position.column });
  }
  onDidChangeCursorPosition(listener: PositionListener): { dispose(): void } {
    this.moving = [...this.moving, listener];
    return { dispose: () => { this.moving = this.moving.filter((l) => l !== listener); } };
  }
  readonly find = new FakeFind(); // #1233
  centred?: number; // the last range revealed in the centre, its first line
  getContribution(id: string): FakeFind | null { return id === 'editor.contrib.findController' ? this.find : null; }
  revealRangeInCenter({ startLineNumber }: { startLineNumber: number }): void { this.centred = startLineNumber; }
  ran: string[] = []; // #1233: the actions run, by id
  getAction(id: string): { run(): Promise<void> } { return { run: async () => { this.ran = [...this.ran, id]; } }; }
  actions: { id: string; label: string; precondition?: string; contextMenuGroupId?: string }[] = [];
  addAction(action: { id: string; label: string; precondition?: string; contextMenuGroupId?: string }): void { this.actions = [...this.actions, action]; }
  showFoldingControls?: string;
  revealPositionInCenter(_position: Position): void {}
  focus(): void {}
  glyphMargin = false; // #1233: the real one gives the column no width until it is asked for
  updateOptions({ fontFamily, readOnly, glyphMargin, showFoldingControls }: { fontFamily?: string; readOnly?: boolean; glyphMargin?: boolean; showFoldingControls?: string }): void {
    if (fontFamily !== undefined) this.fontFamily = fontFamily;
    if (readOnly !== undefined) this.readOnly = readOnly;
    if (glyphMargin !== undefined) this.glyphMargin = glyphMargin;
    if (showFoldingControls !== undefined) this.showFoldingControls = showFoldingControls;
  }
  setHiddenAreas(ranges: { startLineNumber: number; endLineNumber: number }[]): void { this.hiddenAreas = ranges.map(({ startLineNumber, endLineNumber }) => ({ startLineNumber, endLineNumber })); }
  revealLineInCenter(_line: number): void {}
  getTopForLineNumber(line: number): number { return (line - 1) * FAKE_LINE_HEIGHT; }
  getScrollTop(): number { return 0; }
  onDidScrollChange(_listener: unknown): { dispose(): void } { return { dispose: () => undefined }; }
  getModel(): FakeModel { return this.model; }
  getRawOptions(): { fontFamily: string } { return { fontFamily: this.fontFamily }; }
  getOption(id: number): number | string | undefined {
    if (id === WORD_SEPARATORS_OPTION) return ' ';
    return id === LINE_HEIGHT_OPTION ? FAKE_LINE_HEIGHT : undefined;
  }
  createDecorationsCollection(initial: FakeDecoration[] = []): { set(list: FakeDecoration[]): void; clear(): void } {
    const collection = { list: initial };
    this.marks = [...this.marks, collection];
    return { set: (list) => { collection.list = list; }, clear: () => { collection.list = []; } };
  }
  onDidChangeModelContent(listener: Listener): { dispose(): void } { return this.model.onDidChangeContent(listener); }
  onMouseDown(listener: MouseListener): { dispose(): void } {
    this.mouse = [...this.mouse, listener];
    return { dispose: () => { this.mouse = this.mouse.filter((l) => l !== listener); } };
  }
  onDidChangeCursorSelection(listener: SelectionListener): { dispose(): void } {
    this.selecting = [...this.selecting, listener];
    return { dispose: () => { this.selecting = this.selecting.filter((l) => l !== listener); } };
  }
  /** What selecting text in the editor does (#331). */
  select(selection: FakeSelection): void {
    this.selection = selection;
    for (const listener of this.selecting) listener({ selection });
  }
  getSelection(): FakeSelection | null { return this.selection ?? null; }
  /** Monaco's setSelection (#982): its selection event reports the new one. */
  setSelection(selection: FakeSelection): void { this.select(selection); }
  /** What a click on the gutter's mark column at `line` does, `offsetX` px into it; hasFoldControl: the line shows Monaco's fold icon there;
   * isBare: the line has no decoration, so Monaco's target is its row, beside one that has a fold icon. */
  clickGutter(line: number, { offsetX = 0, hasFoldControl = false, isBare = false }: { offsetX?: number; hasFoldControl?: boolean; isBare?: boolean } = {}): void {
    const lines = document.createElement('div');
    const row = lines.appendChild(document.createElement('div'));
    const mark = document.createElement('div');
    mark.className = 'cldr';
    if (!isBare) row.append(mark);
    const element = isBare ? row : mark;
    const iconRow = isBare ? lines.appendChild(document.createElement('div')) : row;
    if (hasFoldControl || isBare) iconRow.appendChild(document.createElement('div')).className = 'cldr codicon codicon-folding-expanded';
    for (const listener of this.mouse) listener({ target: { type: GUTTER_LINE_DECORATIONS, position: { lineNumber: line, column: 1 }, element, detail: { offsetX } } });
  }
  /** What a click on the glyph margin at `line` does (#980). */
  clickGlyph(line: number): void {
    for (const listener of this.mouse) listener({ target: { type: GUTTER_GLYPH_MARGIN, position: { lineNumber: line, column: 1 }, element: null, detail: { offsetX: 0 } } });
  }
  changeViewZones(change: (accessor: { addZone(zone: FakeZone): string; removeZone(id: string): void }) => void): void {
    change({
      addZone: (zone) => {
        zoneCount += 1;
        const id = `z${zoneCount}`;
        this.zones.set(id, zone);
        this.host.append(zone.domNode);
        return id;
      },
      removeZone: (id) => {
        this.zones.get(id)?.domNode.remove();
        this.zones.delete(id);
      },
    });
  }
  addOverlayWidget(widget: { getDomNode(): HTMLElement }): void { this.host.append(widget.getDomNode()); }
  removeOverlayWidget(widget: { getDomNode(): HTMLElement }): void { widget.getDomNode().remove(); }
  getLayoutInfo(): { contentLeft: number; contentWidth: number; verticalScrollbarWidth: number } { return { contentLeft: 60, contentWidth: 800, verticalScrollbarWidth: 14 }; }
  onDidLayoutChange(): { dispose(): void } { return { dispose: () => undefined }; }
  /** The zones standing, in the order they were added. */
  shownZones(): FakeZone[] { return [...this.zones.values()]; }
  onKeyDown(listener: KeyListener): { dispose(): void } {
    this.keys = [...this.keys, listener];
    return { dispose: () => { this.keys = this.keys.filter((l) => l !== listener); } };
  }
  /** What a key pressed while the editor has the focus does. */
  pressKey(key: string): void {
    for (const listener of this.keys) listener({ browserEvent: new KeyboardEvent('keydown', { key }) });
  }
  onDidDispose(listener: Listener): { dispose(): void } {
    this.ends = [...this.ends, listener];
    return { dispose: () => { this.ends = this.ends.filter((l) => l !== listener); } };
  }
  dispose(): void {
    this.disposed = true;
    for (const end of this.ends) end();
  }
}

/** The changes pane's diff editor (#668): the base's model on the left, a FakeEditor over the file's model on the right. */
export class FakeDiffEditor {
  static all: FakeDiffEditor[] = [];
  readonly original: FakeModel;
  readonly modifiedEditor: FakeEditor;
  disposed = false;

  constructor(host: HTMLElement, original: FakeModel, modified: FakeModel, onSave: () => void, fontFamily: string, onSaveUnformatted: () => void) {
    this.original = original;
    this.modifiedEditor = new FakeEditor(host, modified, onSave, fontFamily, onSaveUnformatted);
    FakeDiffEditor.all.push(this);
  }

  getModifiedEditor(): FakeEditor { return this.modifiedEditor; }
  dispose(): void {
    this.disposed = true;
    this.modifiedEditor.dispose();
  }
}

const LANGUAGES = [{ id: 'typescript', extensions: ['.ts', '.tsx'] }, { id: 'markdown', extensions: ['.md'] }, { id: 'dockerfile', filenames: ['Dockerfile'] }, { id: 'python', extensions: ['.py'] }];

/** What @/lib/monaco exports, faked. */
export const monacoModule = {
  applied: [] as [string, string][],
  applySyntaxFor(model: FakeModel, path: string): void { monacoModule.applied.push([model.language, path]); },
  attachGutterMarks, // the real marks, over the fake editor (#668)
  monaco: {
    MarkerSeverity: { Error: 8, Warning: 4, Info: 2, Hint: 1 },
    Uri: { parse: (value: string) => ({ toString: () => value }) },
    editor: {
      createModel: (text: string, language?: string) => new FakeModel(text, language ?? 'plaintext'),
      create: (host: HTMLElement, { model, fontFamily }: { model: FakeModel; fontFamily?: string }) => new FakeEditor(host, model, () => undefined, fontFamily ?? ''),
      MouseTargetType: { GUTTER_GLYPH_MARGIN, GUTTER_LINE_DECORATIONS },
      EditorOption: { lineHeight: LINE_HEIGHT_OPTION, wordSeparators: WORD_SEPARATORS_OPTION },
      setModelMarkers: (model: FakeModel, owner: string, list: unknown[]) => { markers.push({ model, owner, list }); },
      setModelLanguage: (model: FakeModel, language: string) => { model.language = language; }, // an untitled buffer saved as a file (#818)
      registerEditorOpener: () => ({ dispose: () => undefined }),
    },
    languages: {
      getLanguages: () => LANGUAGES,
      CompletionItemKind: { Text: 18, Method: 0, Function: 1 }, CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
      registerCompletionItemProvider: register('completion'), registerHoverProvider: register('hover'),
      registerDefinitionProvider: register('definition'), registerCodeActionProvider: register('codeAction'),
    },
  },
  createEditor: (host: HTMLElement, model: FakeModel, { fontFamily, onSave, onSaveUnformatted }: { fontFamily: string; onSave(): void; onSaveUnformatted(): void }) => {
    const editor = new FakeEditor(host, model, onSave, fontFamily, onSaveUnformatted);
    return { editor, dispose: () => editor.dispose() };
  },
  createDiffEditor: (host: HTMLElement, original: FakeModel, modified: FakeModel, { fontFamily, onSave, onSaveUnformatted }: { fontFamily: string; onSave(): void; onSaveUnformatted(): void }) => {
    const editor = new FakeDiffEditor(host, original, modified, onSave, fontFamily, onSaveUnformatted);
    return { editor, dispose: () => editor.dispose() };
  },
};

export function resetMonacoFakes(): void {
  FakeModel.all = [];
  FakeEditor.all = [];
  FakeDiffEditor.all = [];
  monacoModule.applied = [];
  registered.length = 0;
  markers.length = 0;
}
