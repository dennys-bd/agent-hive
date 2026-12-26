import { CheckersSection } from '@/components/settings/CheckersSection';
import { FormattersEditor } from '@/components/settings/FormattersEditor';
import { InstallRow } from '@/components/settings/InstallRow';
import { WorkspaceScopePicker } from '@/components/settings/WorkspaceScopePicker';
import { CardGroup } from '@/components/settings/WorkspacesEditor';
import { useDistroInstalls } from '@/hooks/use-editor-installs';
import { t } from '@/i18n';
import { distroOf } from '@/lib/machines';
import type { LanguageDraft } from '@/lib/settings-format';
import { settingAnchor } from '@/lib/settings-search';
import { type LanguageDef, type ServerDef, serverDef } from '../../../languages';
import type { CheckerState, EditorInstalls, FormatterState, InstallAction, InstallState, InstallTarget, MachineId } from '../../../types';

interface LanguageDetailProps {
  language: LanguageDef; draft: LanguageDraft; names: readonly string[]; installs?: EditorInstalls; states?: FormatterState[]; checkerStates?: CheckerState[];
  machine?: MachineId; // the distro whose install the footer asked for (#1347)
  onAct(target: InstallTarget, action: InstallAction): void; onChange(draft: LanguageDraft): void;
}

const VIA_TOOL = { npm: 'npm', toolchain: 'go install', github: '', system: '' } as const; // requer's hint: what the install runs

function SyntaxRow({ language, installs, onAct }: Pick<LanguageDetailProps, 'language' | 'installs' | 'onAct'>) {
  const { syntax } = language;
  if (syntax === 'builtin') return <InstallRow name={t('settings.syntax.monaco')} via={t('settings.syntax.builtinSource')} state={{ state: 'builtin' }} onAct={() => undefined} />;
  if (syntax === undefined) return null;
  return <InstallRow name={syntax} via={t('settings.syntax.source')} state={installs?.syntaxes[syntax]} onAct={(action) => onAct({ kind: 'syntax', id: syntax }, action)} />;
}

const requiresHintOf = ({ id, install }: ServerDef, state?: InstallState): string =>
  t('settings.install.requiresHint', { server: id, via: VIA_TOOL[install], tool: state?.state === 'requires' ? state.tool : '' });

// The same server in a distro (#1347): its own state and actions; the scope is not per machine, so its chips are the first row's
function DistroServerRow({ server, machine, isOff }: { server: ServerDef; machine: MachineId; isOff: boolean }) {
  const { servers, act } = useDistroInstalls(machine);
  const { id, install } = server;
  const state = servers?.[id];
  const via = t('settings.server.viaOn', { via: t(`settings.server.via.${install}`), distro: distroOf(machine) });
  return <InstallRow name={id} via={via} state={state} isOff={isOff} requiresHint={requiresHintOf(server, state)} onAct={(action) => act(id, action)} />;
}

function ServerRow({ language, draft, names, installs, machine, onAct, onChange }: Omit<LanguageDetailProps, 'states' | 'checkerStates'>) {
  if (language.server === undefined) return <p className="text-muted-foreground text-xs">{t('settings.server.none')}</p>;
  const server = serverDef(language.server);
  const { id } = server;
  const state = installs?.servers[id];
  const isOff = draft.server !== 'all' && draft.server.length === 0;
  return (
    <>
      <InstallRow
        name={id} via={t(`settings.server.via.${server.install}`)} state={state} isOff={isOff} requiresHint={requiresHintOf(server, state)}
        scope={<WorkspaceScopePicker label={t('settings.scope.of', { item: id })} scope={draft.server} names={names} onChange={(scope) => onChange({ ...draft, server: scope })} />}
        onAct={(action) => onAct({ kind: 'server', id }, action)}
      />
      {machine !== undefined && <DistroServerRow server={server} machine={machine} isOff={isOff} />}
    </>
  );
}

/** The selected language (#780): its syntax, its language server with its chips, its formatters and its checkers (#782); other has formatters only. */
export function LanguageDetail(props: LanguageDetailProps) {
  const { language, draft, names, states, onChange } = props;
  const name = t(`editor.language.${language.id}`);
  return (
    <section id={settingAnchor('settings.languages', language.id)} aria-label={name} className="flex min-w-0 flex-col gap-4 p-5">
      <header className="flex items-baseline gap-3">
        <h3 className="font-semibold text-lg leading-none">{name}</h3>
        <span className="font-mono text-muted-foreground text-xs">{language.extensions.join(' ')}</span>
      </header>
      {language.syntax !== undefined && <CardGroup title={t('settings.syntax')} hint={t('settings.syntax.hint')} anchor={settingAnchor('settings.syntax', language.id)}><SyntaxRow {...props} /></CardGroup>}
      {language.id !== 'other' && <CardGroup title={t('settings.server')} hint={t('settings.server.hint')} anchor={settingAnchor('settings.server', language.id)}><ServerRow {...props} /></CardGroup>}
      <CardGroup title={t('settings.formatters')} hint={t('settings.formatters.hint')} anchor={settingAnchor('settings.formatters', language.id)}>
        <FormattersEditor language={language} draft={draft} names={names} states={states} onChange={onChange} />
      </CardGroup>
      <CardGroup title={t('settings.checkers')} hint={t('settings.checkers.hint')} anchor={settingAnchor('settings.checkers', language.id)}>
        <CheckersSection language={language} draft={draft} names={names} installs={props.installs} states={props.checkerStates} onAct={props.onAct} onChange={onChange} />
      </CardGroup>
    </section>
  );
}
