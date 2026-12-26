// The reads behind Settings › editor's installs (#1350): one per machine, each on its own, since a distro's helper can take long to start.
import type { DistroInstalls, EditorInstallEvent, EditorInstalls, InstallAction, InstallTarget, MachineId } from '../../types.js';
import { LOCAL_MACHINE } from '../../types.js';
import { getJson, postJson } from './api.js';
import { onEditorInstall } from './editor-install-events.js';
import { onMachines } from './machine-events.js';
import { refusalToast } from './refusal-toast.js';
import { lineKey, type MachineRead, type PageInstalls, withInstallEvent } from './settings-languages.js';
import { toast } from './toast.js';

const INSTALLS = '/settings/editor/installs';
const HTTP_NOT_FOUND = 404;

export interface Held { installs: PageInstalls; checking: ReadonlySet<string> } // checking: the lines being rechecked, by lineKey
type Answer = DistroInstalls & Partial<EditorInstalls>; // a distro has servers only

// newest: the number of each machine's newest read; an answer of an older one is dropped. heard: the events of a machine since its running
// read began, which its answer may be older than
interface Reader { held: Held; show(held: Held): void; isLive: boolean; newest: ReadonlyMap<MachineId, number>; heard: ReadonlyMap<MachineId, readonly EditorInstallEvent[]> }

const reading = (id: MachineId): MachineRead => ({ id, read: 'reading' });

function update(r: Reader, change: (held: Held) => Held): void {
  r.held = change(r.held);
  if (r.isLive) r.show(r.held);
}

const setMachine = (r: Reader, next: MachineRead): void => update(r, (held) =>
  ({ ...held, installs: { ...held.installs, machines: held.installs.machines.map((m) => (m.id === next.id ? next : m)) } }));

/** Why a request's machine could not be asked; undefined when it could, and something else failed. */
function machineReason(err: unknown): string | undefined {
  const { status, body } = err as { status?: unknown; body?: { reason?: unknown } };
  if (typeof body?.reason === 'string') return body.reason;
  return status === HTTP_NOT_FOUND ? 'distro_missing' : undefined;
}

const withAnswer = (installs: PageInstalls, id: MachineId, { servers, syntaxes = installs.syntaxes }: Answer): PageInstalls =>
  ({ syntaxes, machines: installs.machines.map((m) => (m.id === id ? { id, read: 'read', servers } : m)) });

async function read(r: Reader, id: MachineId): Promise<void> {
  const n = (r.newest.get(id) ?? 0) + 1;
  r.newest = new Map<MachineId, number>([...r.newest, [id, n]]);
  r.heard = new Map<MachineId, readonly EditorInstallEvent[]>([...r.heard, [id, []]]);
  const isStale = (): boolean => !r.isLive || r.newest.get(id) !== n;
  try {
    const answer = await getJson<Answer>(id === LOCAL_MACHINE ? INSTALLS : `${INSTALLS}?machine=${encodeURIComponent(id)}`);
    if (isStale()) return;
    const heard = r.heard.get(id) ?? [];
    update(r, (held) => ({ ...held, installs: heard.reduce(withInstallEvent, withAnswer(held.installs, id, answer)) }));
  } catch (err) {
    if (isStale()) return;
    if (id === LOCAL_MACHINE) toast.error(err instanceof Error ? err.message : String(err)); // a distro's failure is its banner's
    setMachine(r, { id, read: 'refused', reason: machineReason(err) ?? 'unknown' });
  }
  r.heard = new Map([...r.heard].filter(([machine]) => machine !== id));
}

function hear(r: Reader, event: EditorInstallEvent): void {
  const heard = r.heard.get(event.machine);
  if (heard !== undefined) r.heard = new Map<MachineId, readonly EditorInstallEvent[]>([...r.heard, [event.machine, [...heard, event]]]);
  update(r, (held) => ({ ...held, installs: withInstallEvent(held.installs, event) }));
}

function check(r: Reader, id: MachineId): void {
  const machine = r.held.installs.machines.find((m) => m.id === id);
  if (machine?.read !== 'refused') return;
  setMachine(r, { id, read: 'reading', was: machine.reason });
  void read(r, id);
}

const REMEMBERED: readonly string[] = ['node_failed', 'node_missing', 'node_old']; // what a failed job leaves: the last two when its Node does not run there

// The banner's button. A Node that failed is remembered until a check asks for it again (#1314), so a read alone would answer the same. Never on
// an event: with no network, each failure would then start the next download
async function checkAgain(r: Reader, id: MachineId): Promise<void> {
  const machine = r.held.installs.machines.find((m) => m.id === id);
  if (machine?.read !== 'refused' || !REMEMBERED.includes(machine.reason)) return check(r, id);
  setMachine(r, { id, read: 'reading', was: machine.reason });
  await postJson('/tools/check', { machine: id }).catch(() => undefined); // the read says what is wrong
  await read(r, id);
}

const mark = (r: Reader, key: string, isChecking: boolean): void =>
  update(r, (held) => ({ ...held, checking: new Set([...held.checking].filter((other) => other !== key).concat(isChecking ? [key] : [])) }));

async function act(r: Reader, { kind, id }: InstallTarget, action: InstallAction, machine: MachineId = LOCAL_MACHINE): Promise<void> {
  const n = r.newest.get(machine);
  const key = lineKey(machine, id);
  if (action === 'recheck') mark(r, key, true);
  try {
    await postJson(`${INSTALLS}/${kind}/${encodeURIComponent(id)}`, machine === LOCAL_MACHINE ? { action } : { action, machine });
  } catch (err) {
    refusalToast(err as Error);
    // no event follows a refusal, so the lines of a distro that stopped would keep their buttons. A read started since knows better
    const reason = machineReason(err);
    if (machine !== LOCAL_MACHINE && reason !== undefined && r.newest.get(machine) === n) setMachine(r, { id: machine, read: 'refused', reason });
  } finally {
    if (action === 'recheck') mark(r, key, false); // not on the event: a refused recheck sends none
  }
}

function open(r: Reader, machines: readonly MachineId[], show: (held: Held) => void): () => void {
  r.isLive = true;
  r.show = show;
  update(r, (held) => ({ ...held, installs: { ...held.installs, machines: machines.map((id) => held.installs.machines.find((m) => m.id === id) ?? reading(id)) } }));
  const stops = [onEditorInstall((event) => hear(r, event)), onMachines(({ machine }) => check(r, machine))]; // Node may have been installed there
  for (const id of new Set<MachineId>([LOCAL_MACHINE, ...machines])) void read(r, id); // local always: the syntax packages are the host's
  return () => {
    r.isLive = false;
    for (const stop of stops) stop();
  };
}

export function readerOf(machines: readonly MachineId[]) {
  const r: Reader = { held: { installs: { machines: machines.map(reading) }, checking: new Set() }, show: () => undefined, isLive: false, newest: new Map(), heard: new Map() };
  return {
    held: r.held,
    open: (ids: readonly MachineId[], show: (held: Held) => void) => open(r, ids, show),
    act: (target: InstallTarget, action: InstallAction, machine?: MachineId): void => { void act(r, target, action, machine); },
    check: (machine: MachineId): void => { void checkAgain(r, machine); },
  };
}
