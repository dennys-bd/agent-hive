import { useEffect, useState } from 'react';
import { type Held, readerOf } from '@/lib/editor-installs-read';
import type { InstallAction, InstallTarget, MachineId } from '../../types.js';

export interface EditorInstallsRead extends Held {
  act(target: InstallTarget, action: InstallAction, machine?: MachineId): void; // absent is this computer; the event answers
  check(machine: MachineId): void; // a distro that could not be read, again
}

const SEPARATOR = '\n'; // in no distro's name

/** Settings › editor's installs (#780) on each machine in use (#1350): read once per machine, then kept by the state stream's editorInstall
 *  events. The host's syntax packages are read whatever the machines. */
export function useEditorInstalls(machines: readonly MachineId[]): EditorInstallsRead {
  const [reader] = useState(() => readerOf(machines));
  const [held, setHeld] = useState<Held>(reader.held);
  const ids = machines.join(SEPARATOR); // the caller's array is new on each render
  useEffect(() => reader.open(ids.split(SEPARATOR) as MachineId[], setHeld), [reader, ids]);
  return { ...held, act: reader.act, check: reader.check };
}
