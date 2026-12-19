import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { applyProposal, type AssistAnswer, proposalHunk } from '../../src/assist';
import { setLanguage } from '@/i18n';
import { resetViewState } from '@/lib/view-state';
import { FakeEditor, resetMonacoFakes } from './monaco-fake';
import { type AssistBody, BUILD_TEXT, CATALOGUE, type ItemsServer, json, readOf, type SaveBody, SPEC_TEXT, stubItems, VARS_ORIGINAL, VARS_TEXT } from './plugins-fixtures';
import { PluginsWindow } from './skill-editor-harness';
import type { MarginAnnotations, TemplateTextProps } from '@/components/plugins/TemplateText';

vi.mock('@/lib/monaco', async () => (await import('./monaco-fake')).monacoModule);
// #982: the annotations TemplateText receives, as #981's margin will read them; the real TemplateText renders as before
const seen = vi.hoisted(() => ({ annotations: undefined as MarginAnnotations | undefined }));
vi.mock('@/components/plugins/TemplateText', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/components/plugins/TemplateText')>();
  return { ...real, TemplateText: (props: TemplateTextProps) => { seen.annotations = props.annotations; return real.TemplateText(props); } };
});

const BUILD = readOf('hive:build', 'mine', { 'SKILL.md.liquid': BUILD_TEXT, 'scripts/slice.py': 'print(1)\n' });
const SPEC = readOf('hive:spec', null, { 'SKILL.md': SPEC_TEXT });
const PROPOSAL = { from: 9, to: 9, text: 'Intro.\nThen /hive:pr.' };
const ANSWER: AssistAnswer = { proposal: PROPOSAL, hunk: proposalHunk(BUILD_TEXT, PROPOSAL), text: applyProposal(BUILD_TEXT, PROPOSAL), changed: true };
// the look: line 9 kept above its two new lines
const LOOK_TEXT = BUILD_TEXT.replace('Intro, then /hive:pr.\n', 'Intro, then /hive:pr.\nIntro.\nThen /hive:pr.\n');
const PLACEHOLDER = 'pedir ao agente… selecione um trecho para mudar só ele';
const RUNNING = 'o agente está trabalhando…';
const NEVER = (): Promise<Response> => new Promise<Response>(() => undefined);
const serverOf = (extra: Partial<ItemsServer> = {}): ItemsServer => ({ catalogue: CATALOGUE, reads: { 'hive:build@mine': BUILD, 'hive:spec@': SPEC }, ...extra });
const echo = (_id: string, body: SaveBody): Response => json(readOf('hive:build', 'mine', { 'SKILL.md.liquid': body.text, 'scripts/slice.py': 'print(1)\n' }));
const view = (): FakeEditor => FakeEditor.all.at(-1)!;
const PASSAGE = 'pedir ao agente… o pedido muda só essas linhas';
const passageField = (): HTMLInputElement => screen.getByPlaceholderText(PASSAGE);
const field = (): HTMLInputElement => screen.getByPlaceholderText(PLACEHOLDER);
const fileTab = (name: string): HTMLElement => screen.getByRole('tab', { name });
const mapChip = (name: string): HTMLElement => within(screen.getByRole('navigation', { name: 'mapa' })).getByRole('button', { name });
const jumps = (): number[] => view().decorations.filter((d) => d.options.className === 'template-jump').map((d) => d.range.startLineNumber);
const sidebarItem = (name: string): HTMLElement => within(screen.getByRole('navigation', { name: 'Plugins' })).getByRole('button', { name: new RegExp(`^${name}`) });
async function open(name: string): Promise<void> {
  fireEvent.click(await within(await screen.findByRole('region', { name: 'skills' })).findByRole('button', { name: new RegExp(`^${name}`) }));
  await waitFor(() => expect(view().hiddenAreas.length).toBeGreaterThan(0));
}
function ask(request: string, input: () => HTMLInputElement = field): void {
  fireEvent.change(input(), { target: { value: request } });
  fireEvent.keyDown(input(), { key: 'Enter' });
}

beforeEach(() => {
  setLanguage('pt');
  resetMonacoFakes();
  resetViewState({ pluginsView: { isMarginOpen: true } }); // #1233: the margin starts closed; these cases read its column
});
afterEach(() => vi.unstubAllGlobals());

test('a selection made before the text stopped being writable is not sent once it is writable again (#331)', async () => {
  const user = userEvent.setup();
  const bodies: AssistBody[] = [];
  stubItems(serverOf({ assist: (_id, body) => { bodies.push(body); return json({ ...ANSWER, text: body.text, changed: false }); } }));
  render(<PluginsWindow />);
  await open('build');
  act(() => view().select({ startLineNumber: 9, startColumn: 1, endLineNumber: 9, endColumn: 26 }));
  await user.click(screen.getByRole('radio', { name: 'hive-site' }));
  await waitFor(() => expect(view().readOnly).toBe(true));
  await user.click(screen.getByRole('radio', { name: 'template' }));
  await waitFor(() => expect(view().readOnly).toBe(false));
  ask('shorter');
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]?.selection).toBeUndefined();
}, 20_000); // two Radix selects under a loaded gate

test('⌘I with the focus in the text focuses the field: the capture-phase key never reaches Monaco (#331)', async () => {
  stubItems(serverOf());
  render(<PluginsWindow />);
  await open('build');
  const monacoKey = vi.fn();
  view().host.addEventListener('keydown', monacoKey);
  fireEvent.keyDown(view().host, { key: 'i', code: 'KeyI', ctrlKey: true });
  expect(field()).toHaveFocus();
  expect(monacoKey).not.toHaveBeenCalled();
});

test('a request over selected lines posts them; the proposal marks old and new lines in a read-only text; accept writes and saves it, the tab clean (#331)', async () => {
  const bodies: AssistBody[] = [];
  const saves: SaveBody[] = [];
  stubItems(serverOf({ assist: (_id, body) => { bodies.push(body); return json(ANSWER); }, save: (id, body) => { saves.push(body); return echo(id, body); } }));
  render(<PluginsWindow />);
  await open('build');
  act(() => view().select({ startLineNumber: 9, startColumn: 1, endLineNumber: 9, endColumn: 26 }));
  ask('two sentences', passageField);
  await waitFor(() => expect(view().model.getValue()).toBe(LOOK_TEXT));
  expect(bodies).toEqual([{ version: 'mine', path: 'SKILL.md.liquid', text: BUILD_TEXT, request: 'two sentences', selection: { startLine: 9, endLine: 9 }, agent: 'claude' }]);
  const marks = view().decorations.filter((d) => d.options.isWholeLine && d.options.className?.startsWith('template-proposal'));
  expect(marks.map((d) => [d.range.startLineNumber, d.options.className])).toEqual([[9, 'template-proposal-old'], [10, 'template-proposal-new'], [11, 'template-proposal-new']]);
  expect(within(screen.getByRole('group', { name: 'condições' })).getByText('proposta do agente').tagName).toBe('SPAN'); // #492: a note, not a button
  expect([view().readOnly, field().disabled]).toEqual([true, true]);
  expect(screen.getByText('mudança marcada no texto (linhas 9–11)')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'aceitar' }));
  await waitFor(() => expect(saves.map((s) => s.text)).toEqual([ANSWER.text]));
  await waitFor(() => expect(fileTab('SKILL.md.liquid')).toHaveAttribute('data-dirty', 'false'));
  expect([view().model.getValue(), view().readOnly, screen.queryByText('two sentences')]).toEqual([ANSWER.text, false, null]);
});

test("discard puts the file's text back and writes nothing; both swaps set the value, so ⌘Z cannot bring the proposal back (#331)", async () => {
  const saves: SaveBody[] = [];
  stubItems(serverOf({ assist: () => json(ANSWER), save: (id, body) => { saves.push(body); return echo(id, body); } }));
  render(<PluginsWindow />);
  await open('build');
  const setValue = vi.spyOn(view().model, 'setValue');
  ask('two sentences');
  await waitFor(() => expect(view().model.getValue()).toBe(LOOK_TEXT));
  fireEvent.click(screen.getByRole('button', { name: 'descartar' }));
  await waitFor(() => expect(view().model.getValue()).toBe(BUILD_TEXT));
  expect([setValue.mock.calls.map(([text]) => text), saves, fileTab('SKILL.md.liquid').getAttribute('data-dirty'), view().readOnly]).toEqual([[LOOK_TEXT, BUILD_TEXT], [], 'false', false]);
});

test('switching file while the agent works cancels the request; the other file proposes nothing (#331)', async () => {
  const signals: (AbortSignal | null | undefined)[] = [];
  stubItems(serverOf({ assist: (_id, _body, signal) => { signals.push(signal); return NEVER(); } }));
  render(<PluginsWindow />);
  await open('build');
  ask('two sentences');
  expect(await screen.findByText(RUNNING)).toBeInTheDocument();
  fireEvent.click(fileTab('slice.py'));
  await waitFor(() => expect(signals[0]?.aborted).toBe(true));
  await waitFor(() => expect(field()).toBeEnabled());
  expect([screen.queryByText(RUNNING), screen.queryByRole('button', { name: 'aceitar' }), view().model.getValue()]).toEqual([null, null, 'print(1)\n']);
});

test("the chip's pick holds for the next item, and its request runs that agent (#331)", async () => {
  const bodies: AssistBody[] = [];
  stubItems(serverOf({ assist: (_id, body) => { bodies.push(body); return json({ ...ANSWER, text: body.text, changed: false }); } }));
  render(<PluginsWindow />);
  await open('build');
  fireEvent.click(screen.getByRole('button', { name: 'agente e modelo' }));
  fireEvent.click(within(await screen.findByRole('group', { name: 'agente' })).getByRole('button', { name: /codex/ }));
  fireEvent.click(sidebarItem('spec'));
  await waitFor(() => expect(view().model.getValue()).toBe(SPEC_TEXT));
  expect(screen.getByRole('button', { name: 'agente e modelo' })).toHaveTextContent('codex');
  ask('shorter');
  expect(await screen.findByText('o agente não propôs mudança')).toBeInTheDocument();
  expect(bodies.map((b) => [b.path, b.agent])).toEqual([['SKILL.md', 'codex']]);
});

test('while the agent works the annotation card offers no fix (#331)', async () => {
  // VARS_TEXT with e2eCommand valued everywhere: one annotation left, reviewDepth unused, whose card has a fix
  const oneVars = VARS_TEXT.replace('{ hive-site: pnpm e2e,', '{ agent-hive: pnpm e2e, hive-site: pnpm e2e,');
  const reads = { 'hive:build@mine': readOf('hive:build', 'mine', { 'SKILL.md.liquid': oneVars }), 'hive:build@': readOf('hive:build', null, { 'SKILL.md': VARS_ORIGINAL }) };
  stubItems(serverOf({ reads, assist: NEVER }));
  render(<PluginsWindow />);
  await open('build');
  fireEvent.click(within(screen.getByRole('group', { name: 'modo' })).getByRole('button', { name: 'texto' }));
  const margin = (): HTMLElement => screen.getByRole('group', { name: 'anotações' });
  expect(await within(margin()).findByRole('button', { name: 'aplicar correção' })).toBeInTheDocument();
  ask('drop reviewDepth');
  await screen.findByText(RUNNING);
  expect(within(margin()).queryByRole('button', { name: 'aplicar correção' })).toBeNull();
});

test('a refused request gives the field its words back; a sent one leaves it empty (#331)', async () => {
  stubItems(serverOf({ assist: () => json({ error: 'busy', code: 'busy' }, 409) }));
  render(<PluginsWindow />);
  await open('build');
  ask('two sentences');
  expect(await screen.findByText(/agente/, { selector: '[role=status]' })).toBeInTheDocument();
  await waitFor(() => expect(field().value).toBe('two sentences'));
});

test('accepting a swap keeps the editor view: the view state saved before the swap is restored after it (#331)', async () => {
  stubItems(serverOf({ assist: () => json(ANSWER) }));
  render(<PluginsWindow />);
  await open('build');
  const restore = vi.spyOn(view(), 'restoreViewState');
  ask('two sentences');
  await waitFor(() => expect(view().model.getValue()).toBe(LOOK_TEXT));
  fireEvent.click(screen.getByRole('button', { name: 'descartar' }));
  await waitFor(() => expect(view().model.getValue()).toBe(BUILD_TEXT));
  expect(restore.mock.calls).toEqual([[{ scrollTop: 40 }], [{ scrollTop: 40 }]]);
});

test("a map chip's jump puts the caret on the line that calls it and paints that line; a caret move clears the paint (#982)", async () => {
  stubItems(serverOf());
  render(<PluginsWindow />);
  await open('build');
  fireEvent.click(mapChip('hive:pr'));
  await waitFor(() => expect(view().position).toEqual({ lineNumber: 9, column: 1 }));
  expect(jumps()).toEqual([9]);
  act(() => view().setPosition({ lineNumber: 12, column: 1 }));
  expect(jumps()).toEqual([]);
});

test('a selection names its lines in the bar and a request then sends them; × clears the editor selection and the chip (#982)', async () => {
  const bodies: AssistBody[] = [];
  stubItems(serverOf({ assist: (_id, body) => { bodies.push(body); return json({ ...ANSWER, text: body.text, changed: false }); } }));
  render(<PluginsWindow />);
  await open('build');
  act(() => view().select({ startLineNumber: 9, startColumn: 3, endLineNumber: 11, endColumn: 4 }));
  expect(screen.getByText('linhas 9–11')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'soltar a seleção' }));
  expect(view().selection).toEqual({ startLineNumber: 9, startColumn: 3, endLineNumber: 9, endColumn: 3 });
  expect([screen.queryByText('linhas 9–11'), field().placeholder]).toEqual([null, PLACEHOLDER]);
  act(() => view().select({ startLineNumber: 9, startColumn: 1, endLineNumber: 9, endColumn: 26 }));
  expect(screen.getByText('linha 9')).toBeInTheDocument();
  ask('shorter', passageField);
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(bodies[0]?.selection).toEqual({ startLine: 9, endLine: 9 });
});

test("a map chip's jump leaves the bar without a passage chip (#982)", async () => {
  stubItems(serverOf());
  render(<PluginsWindow />);
  await open('build');
  act(() => view().select({ startLineNumber: 9, startColumn: 1, endLineNumber: 11, endColumn: 4 }));
  expect(screen.getByText('linhas 9–11')).toBeInTheDocument();
  fireEvent.click(mapChip('hive:pr'));
  await waitFor(() => expect(view().position).toEqual({ lineNumber: 9, column: 1 }));
  expect([screen.queryByText('linhas 9–11'), screen.queryByRole('button', { name: 'soltar a seleção' }), jumps()]).toEqual([null, null, [9]]);
});

test('annotations.passage hands the bar a request and a source line: the field holds it, focused, the editor selects that line, and the chip reads linha 9 (#982)', async () => {
  stubItems(serverOf());
  render(<PluginsWindow />);
  await open('build');
  act(() => seen.annotations?.passage('do x', 9));
  expect(passageField()).toHaveValue('do x');
  expect(passageField()).toHaveFocus();
  expect(view().selection).toEqual({ startLineNumber: 9, startColumn: 1, endLineNumber: 9, endColumn: 22 }); // 'Intro, then /hive:pr.' is 21 long
  expect(screen.getByText('linha 9')).toBeInTheDocument();
});
