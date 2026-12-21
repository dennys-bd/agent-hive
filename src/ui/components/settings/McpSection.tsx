import { CopyCard } from '@/components/settings/CopyCard';
import { McpCards } from '@/components/settings/McpCards';
import { ProtocolCard } from '@/components/settings/ProtocolCard';
import type { Protocol } from '@/hooks/use-protocol';
import { useRenderValues } from '@/hooks/use-render-values';
import { type SettingEntry, settingAnchor, settingEntry } from '@/lib/settings-search';
import { WorkspaceValuesContext } from '@/lib/workspace-values';

/** Settings › mcp and protocol (#1262): the copy of the documents, the Hive's tools, the external servers and the protocol. Each control saves itself. */
export function McpSection({ workspaces, protocol }: { workspaces: readonly string[]; protocol: Protocol }) {
  return (
    <WorkspaceValuesContext.Provider value={useRenderValues()}>
      <CopyCard />
      <McpCards workspaces={workspaces} onSwitched={() => void protocol.reload()} />
      <ProtocolCard protocol={protocol} workspaces={workspaces} />
    </WorkspaceValuesContext.Provider>
  );
}

/** Its entries of the Settings search: a passage has no anchor of its own before the protocol loads, so it lands on the protocol's card. */
export const searchEntries = (): SettingEntry[] => [
  settingEntry('settings.copy.title', 'mcp'), settingEntry('settings.mcp.hiveTools', 'mcp'), settingEntry('settings.mcp.servers', 'mcp'), settingEntry('settings.protocol.title', 'mcp'),
  { ...settingEntry('settings.protocol.passages', 'mcp', 'settings.protocol.title'), anchor: settingAnchor('settings.protocol.title') },
];
