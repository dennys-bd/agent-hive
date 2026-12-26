import { CheckersSection } from '@/components/settings/CheckersSection';
import { FormattersEditor } from '@/components/settings/FormattersEditor';
import { InstallRow } from '@/components/settings/InstallRow';
import { type LanguageMachines, onlyMachine } from '@/components/settings/language-machines';
import { MachineLines } from '@/components/settings/MachineLines';
import { WorkspaceScopePicker } from '@/components/settings/WorkspaceScopePicker';
import { CardGroup } from '@/components/settings/WorkspacesEditor';
import { t } from '@/i18n';
import type { LanguageDraft } from '@/lib/settings-format';
import { serverStateOn } from '@/lib/settings-languages';
import { settingAnchor } from '@/lib/settings-search';
import { type LanguageDef, serverDef } from '../../../languages';
import { type CheckerState, type FormatterState, LOCAL_MACHINE } from '../../../types.js';

interface LanguageDetailProps {
  language: LanguageDef; draft: LanguageDraft; names: readonly string[]; machines: LanguageMachines; states?: FormatterState[]; checkerStates?: CheckerState[];
  onChange(draft: LanguageDraft): void;
}

const VIA_TOOL = { npm: 'npm', toolchain: 'go install', github: '', system: '' } as const; // requer's hint: what the install runs

function SyntaxRow({ language, machines }: Pick<LanguageDetailProps, 'language' | 'machines'>) {
  const { syntax } = language;
  if (syntax === 'builtin') return <InstallRow name={t('settings.syntax.monaco')} via={t('settings.syntax.builtinSource')} state={{ state: 'builtin' }} onAct={() => undefined} />;
  if (syntax === undefined) return null;
  return <InstallRow name={syntax} via={t('settings.syntax.source')} state={machines.installs.syntaxes?.[syntax]} onAct={(action) => machines.act({ kind: 'syntax', id: syntax }, action, LOCAL_MACHINE)} />;
}

function ServerRow({ language, draft, names, machines, onChange }: Omit<LanguageDetailProps, 'states' | 'checkerStates'>) {
  if (language.server === undefined) return <p className="text-muted-foreground text-xs">{t('settings.server.none')}</p>;
  const server = serverDef(language.server);
  const { id } = server;
  const via = t(`settings.server.via.${server.install}`);
  const isOff = draft.server !== 'all' && draft.server.length === 0;
  const scope = <WorkspaceScopePicker label={t('settings.scope.of', { item: id })} scope={draft.server} names={names} onChange={(next) => onChange({ ...draft, server: next })} />;
  const only = onlyMachine(machines);
  if (only === undefined) {
    return (
      <div className="flex flex-col gap-2 rounded-md border px-3 pt-2.5">
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,13rem)] items-center gap-3">
          <div className="flex min-w-0 flex-col">
            <span title={id} className="truncate font-mono text-sm">{id}</span>
            <span className="text-muted-foreground text-xs">{isOff ? `${via} · ${t('settings.install.off')}` : via}</span>
          </div>
          {scope}
        </div>
        <MachineLines server={id} isOff={isOff} machines={machines} />
      </div>
    );
  }
  const state = serverStateOn(machines.installs, only, id);
  const tool = state?.state === 'requires' ? state.tool : '';
  return (
    <InstallRow
      name={id} via={via} state={state} isOff={isOff} requiresHint={t('settings.install.requiresHint', { server: id, via: VIA_TOOL[server.install], tool })}
      scope={scope} onAct={(action) => machines.act({ kind: 'server', id }, action, only)}
    />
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
        <CheckersSection language={language} draft={draft} names={names} machines={props.machines} states={props.checkerStates} onChange={onChange} />
      </CardGroup>
    </section>
  );
}
