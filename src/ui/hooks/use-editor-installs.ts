import { useEffect, useState } from 'react';
import { toast } from '@/lib/toast';
import { getJson, postJson } from '@/lib/api';
import { refusalToast } from '@/lib/refusal-toast';
import { onEditorInstall } from '@/lib/editor-install-events';
import { withInstallEvent } from '@/lib/settings-languages';
import { type EditorInstalls, type InstallAction, type InstallTarget, LOCAL_MACHINE } from '../../types';

/** Settings › editor's installs (#780): read once, then kept by the state stream's editorInstall events; an action posts and the event answers. */
export function useEditorInstalls(): { installs?: EditorInstalls; act(target: InstallTarget, action: InstallAction): void } {
  const [installs, setInstalls] = useState<EditorInstalls>();
  useEffect(() => {
    let live = true;
    getJson<EditorInstalls>('/settings/editor/installs').then((value) => { if (live) setInstalls(value); }, (err: Error) => toast.error(err.message));
    // #1346: the list is this computer's; a distro's installs are for #1350 to show
    const stop = onEditorInstall((event) => { if (event.machine === LOCAL_MACHINE) setInstalls((current) => current && withInstallEvent(current, event)); });
    return () => { live = false; stop(); };
  }, []);
  const act = (target: InstallTarget, action: InstallAction): void => {
    void postJson(`/settings/editor/installs/${target.kind}/${encodeURIComponent(target.id)}`, { action }).catch((err: Error) => refusalToast(err));
  };
  return { installs, act };
}
