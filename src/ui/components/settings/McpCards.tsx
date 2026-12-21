import { useState } from 'react';
import { McpServerForm } from '@/components/settings/McpServerForm';
import { McpServerRow } from '@/components/settings/McpServerRow';
import { McpToolRow } from '@/components/settings/McpToolRow';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { Button } from '@/components/ui/button';
import { type Mcp, type McpServerRow as Row, type ServerDraft, useMcp, VALUE_NOT_SAVED } from '@/hooks/use-mcp';
import { type MessageKey, t } from '@/i18n';

interface ServersProps { mcp: Mcp; servers?: readonly Row[]; workspaces: readonly string[] }

// The servers and the form panel under them: "+ server" opens a new one, a row's name its edit
function ServersCard({ mcp, servers = [], workspaces }: ServersProps) {
  const [isCreating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string>();
  const row = isCreating ? undefined : servers.find((server) => server.name === editing);
  const close = (): void => {
    setEditing(undefined);
    setCreating(false);
  };
  const edit = (name: string): void => {
    setCreating(false);
    setEditing(name);
  };
  const save = async (draft: ServerDraft): Promise<MessageKey | undefined> => {
    const refused = await mcp.saveServer(row?.name, draft);
    if (refused !== undefined && refused !== VALUE_NOT_SAVED) return refused;
    close(); // the definition saved: a value the route did not store shows on the error line, and a retry is an edit
    return undefined;
  };
  const remove = async (): Promise<MessageKey | undefined> => {
    const refused = row === undefined ? undefined : await mcp.removeServer(row.name);
    if (refused === undefined) close();
    return refused;
  };
  return (
    <SettingsGroup title="settings.mcp.servers" flush action={<Button type="button" size="sm" variant="outline" onClick={() => setCreating(true)}>{t('settings.mcp.addServer')}</Button>}>
      {servers.length > 0 && (
        <ul className="flex flex-col">
          {servers.map((server) => (
            <McpServerRow key={server.name} server={server} workspaces={workspaces} onEdit={() => edit(server.name)} onChange={(next) => void mcp.setServer(server.name, next)} />
          ))}
        </ul>
      )}
      {(isCreating || row !== undefined) && (
        <McpServerForm key={row?.name ?? ''} server={row} workspaces={workspaces} onSave={save} onRemove={remove} onCancel={close} />
      )}
    </SettingsGroup>
  );
}

/** The Hive's tools (a lock and its reason, or a switch) and the external servers (target, scope, state, switch) with their form (#334, in
 * Settings since #1262). The cards are there before the read, so the search has where to land. The error line sits between them: a switch of
 * either can be refused. */
export function McpCards({ workspaces, onSwitched }: { workspaces: readonly string[]; onSwitched(): void }) {
  const mcp = useMcp();
  const { read } = mcp;
  return (
    <>
      <SettingsGroup title="settings.mcp.hiveTools" flush>
        {read === undefined && !mcp.hasFailed && <p className="px-5 py-3 text-muted-foreground text-xs">{t('settings.mcp.loading')}</p>}
        {/* a failed re-read keeps the last answer on screen, so the line says it is stale */}
        {mcp.hasFailed && (
          <p role="alert" className="flex items-center gap-2 px-5 py-3 text-destructive text-xs">
            {t('settings.mcp.readFailed')}
            <Button type="button" size="sm" variant="outline" onClick={() => void mcp.reload()}>{t('task.retry')}</Button>
          </p>
        )}
        {read && <ul className="flex flex-col">{read.tools.map((tool) => <McpToolRow key={tool.name} tool={tool} onSwitch={(on) => void mcp.setTool(tool.name, on).then(onSwitched)} />)}</ul>}
      </SettingsGroup>
      {mcp.error && <p role="alert" className="text-destructive text-xs">{t(mcp.error)}</p>}
      <ServersCard mcp={mcp} servers={read?.servers} workspaces={workspaces} />
    </>
  );
}
