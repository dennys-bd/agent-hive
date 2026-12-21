import { LockIcon } from 'lucide-react';
import { Fragment } from 'react';
import { ViewAsSelect } from '@/components/plugins/ViewAsSelect';
import { PassageCard } from '@/components/settings/PassageCard';
import { SettingsGroup } from '@/components/settings/SettingsGroup';
import { Button } from '@/components/ui/button';
import { newKey, type Protocol, type ProtocolBlockView, type ProtocolRead } from '@/hooks/use-protocol';
import { t } from '@/i18n';

export interface ProtocolCardProps { protocol: Protocol; workspaces: readonly string[] }
interface TemplateProps extends ProtocolCardProps { read: ProtocolRead }
interface RenderedProps { protocol: Protocol; read: ProtocolRead; workspace: string }

// A Hive block (handoff 11g): locked. One whose tool mcp turns off is left out of every file, so it shows at .45, struck through, with why
function BlockCard({ block }: { block: ProtocolBlockView }) {
  return (
    <article aria-label={block.id} className={`flex flex-col gap-1 rounded-md border bg-muted/40 px-3 py-2 text-xs ${block.off ? 'opacity-45' : ''}`}>
      <div className="flex items-center gap-1.5 text-muted-foreground">
        <LockIcon aria-hidden className="size-3" />
        <span className="flex-1">{t(block.off ? 'settings.protocol.leftOutBlock' : 'settings.protocol.fromHive')}</span>
        {block.off && block.tool !== undefined && <span>{t('settings.protocol.toolOff', { tool: block.tool })}</span>}
      </div>
      <p className={`whitespace-pre-wrap font-mono text-muted-foreground ${block.off ? 'line-through' : ''}`}>{block.stage}</p>
    </article>
  );
}

// The stage text only: done and stop are the blocks that differ, and a passage goes into both files the same way. Each block, its passages in
// id order, its new draft, then its insert line (none before intro); orphans last, where the render puts them
function Template({ protocol, read, workspaces }: TemplateProps) {
  const orphans = read.passages.filter((p) => p.orphan);
  return (
    <>
      {read.blocks.map((block) => (
        <Fragment key={block.id}>
          <BlockCard block={block} />
          {read.passages.filter((p) => !p.orphan && p.after === block.id).map((p) => (
            <PassageCard key={p.id} protocol={protocol} after={block.id} saved={p} workspaces={workspaces} />
          ))}
          {Object.hasOwn(protocol.drafts, newKey(block.id)) && <PassageCard protocol={protocol} after={block.id} workspaces={workspaces} />}
          <Button type="button" size="xs" variant="ghost" className="self-start text-muted-foreground" onClick={() => protocol.insert(block.id)}>
            {t('settings.protocol.insert')}
          </Button>
        </Fragment>
      ))}
      {orphans.map((p) => <PassageCard key={p.id} protocol={protocol} after={p.after} saved={p} workspaces={workspaces} />)}
    </>
  );
}

// "View as" a workspace: the saved protocol that workspace's runs receive, memory section and mcp.off included, read-only
function Rendered({ protocol, read, workspace }: RenderedProps) {
  const leftOut = read.passages.flatMap(({ id, errors }) =>
    (Object.hasOwn(errors, workspace) ? errors[workspace].slice(0, 1).map(({ message }) => ({ id, message })) : []));
  return (
    <>
      {leftOut.map(({ id, message }) => <p key={id} className="text-destructive text-xs">{t('settings.protocol.passageLeftOut', { id, message })}</p>)}
      {protocol.renderError && <p role="alert" className="text-destructive text-xs">{t(protocol.renderError)}</p>}
      {protocol.rendered !== undefined && (
        <pre role="document" aria-label={t('settings.protocol.rendered', { workspace })} className="whitespace-pre-wrap rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
          {protocol.rendered}
        </pre>
      )}
    </>
  );
}

function Content({ protocol, workspaces }: ProtocolCardProps) {
  const { read, loadError, viewAs } = protocol;
  if (loadError !== undefined) return <p role="alert" className="text-destructive text-xs">{t(loadError)}</p>;
  if (read === undefined) return <p className="text-muted-foreground text-xs">{t('settings.protocol.loading')}</p>;
  if (viewAs !== undefined) return <Rendered protocol={protocol} read={read} workspace={viewAs} />;
  return <Template protocol={protocol} read={read} workspaces={workspaces} />;
}

/** The Hive's protocol as locked blocks with the user's passages between them (#337, in Settings since #1262); with "view as" on a workspace,
 * the text that workspace's runs receive. */
export function ProtocolCard({ protocol, workspaces }: ProtocolCardProps) {
  return (
    <SettingsGroup
      title="settings.protocol.title" hint="settings.protocol.meta"
      action={<ViewAsSelect value={protocol.viewAs} workspaces={workspaces} onChange={protocol.setViewAs} isInline />}
    >
      <div className="flex flex-col gap-2"><Content protocol={protocol} workspaces={workspaces} /></div>
    </SettingsGroup>
  );
}
