import { useEffect, useState } from 'react';
import { toast } from '@/lib/toast';
import { getJson, postJson } from '@/lib/api';
import { refusalToast } from '@/lib/refusal-toast';
import { onEditorInstall } from '@/lib/editor-install-events';
import { withInstallEvent } from '@/lib/settings-languages';
import { type DistroInstalls, type EditorInstalls, type InstallAction, type InstallTarget, LOCAL_MACHINE, type MachineId, type ServerId } from '../../types';

/** Settings › editor's installs (#780): read once, then kept by the state stream's editorInstall events; an action posts and the event answers. */
export function useEditorInstalls(): { installs?: EditorInstalls; act(target: InstallTarget, action: InstallAction): void } {
  const [installs, setInstalls] = useState<EditorInstalls>();
  useEffect(() => {
    let live = true;
    getJson<EditorInstalls>('/settings/editor/installs').then((value) => { if (live) setInstalls(value); }, (err: Error) => toast.error(err.message));
    // #1346: the list is this computer's; a distro's is useDistroInstalls'
    const stop = onEditorInstall((event) => { if (event.machine === LOCAL_MACHINE) setInstalls((current) => current && withInstallEvent(current, event)); });
    return () => { live = false; stop(); };
  }, []);
  const act = (target: InstallTarget, action: InstallAction): void => {
    void postJson(`/settings/editor/installs/${target.kind}/${encodeURIComponent(target.id)}`, { action }).catch((err: Error) => refusalToast(err));
  };
  return { installs, act };
}

/** A distro's servers for Settings › editor (#1347): read once, then kept by that machine's events; its actions name it. A refused read, a
 * stopped distro's, leaves no state. The read waits for the registries, so an event that came before its answer is newer and stays. */
export function useDistroInstalls(machine: MachineId): { servers?: DistroInstalls['servers']; act(id: ServerId, action: InstallAction): void } {
  const [servers, setServers] = useState<DistroInstalls['servers']>();
  useEffect(() => {
    let live = true;
    let newer: Partial<DistroInstalls['servers']> = {};
    getJson<DistroInstalls>(`/settings/editor/installs?${new URLSearchParams({ machine })}`).then((value) => { if (live) setServers({ ...value.servers, ...newer }); }, (err: Error) => toast.error(err.message));
    const stop = onEditorInstall((event) => {
      if (event.machine !== machine || event.kind !== 'server') return;
      newer = { ...newer, [event.id]: event.state };
      setServers((current) => current && { ...current, [event.id]: event.state });
    });
    return () => { live = false; stop(); };
  }, [machine]);
  const act = (id: ServerId, action: InstallAction): void => {
    void postJson(`/settings/editor/installs/server/${encodeURIComponent(id)}`, { action, machine }).catch((err: Error) => refusalToast(err));
  };
  return { servers, act };
}
