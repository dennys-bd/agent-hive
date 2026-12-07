import { LockIcon, XIcon } from 'lucide-react';
import { useState } from 'react';
import type { BenchScenario, BenchSeed, Experiment } from '../../../../types.js';
import { COMMIT_SHA, durationText, minutesMs, minutesText, nextScenarioId, scenarioIdsValid, scenariosText } from '@/components/benchmark/config/config-lib';
import { refusalOf } from '@/components/benchmark/config/save-section';
import { EntryPill, SeedEntries } from '@/components/benchmark/config/SeedEntries';
import { EditFoot, Field, FieldError, Note, Pill, Row, Section, type SectionEdit, useDraft, useSave, Values } from '@/components/benchmark/config/Section';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { WorkspaceSquare } from '@/components/WorkspaceSquare';
import { t } from '@/i18n';
import { useNestedRepos } from '@/lib/nested-repos';

interface SeedProps { experiment: Experiment; edit: SectionEdit }
type EntryList = 'reference' | 'files';
/** The seed section's DOM id: avaliação's editar cenários scrolls to it (#537). */
export const SEED_SECTION_ID = 'config-seed';
const HASH_CHARS = 6;
const COMMIT_CHARS = 7;
const L = {
  workspace: (): string => t('benchmark.config.seed.workspace'), commit: (): string => t('benchmark.config.seed.commit'),
  reference: (): string => t('benchmark.config.seed.reference'), sample: (): string => t('benchmark.config.seed.sample'), scenarios: (): string => t('benchmark.config.seed.scenarios'),
  nested: (): string => t('benchmark.config.seed.nested'), tests: (): string => t('benchmark.config.seed.tests'),
};

// The base branch is not in the UI's state (the plan's QUESTIONS): the commit reads alone, as the header's baseline does
const commitText = (seed: BenchSeed): string => seed.commit.slice(0, COMMIT_CHARS);

// The section's head: its sub line, the hash with the lock, and the note that a seed change makes a new experiment
function seedHead(experiment: Experiment, edit: SectionEdit) {
  return {
    edit, id: SEED_SECTION_ID, title: t('benchmark.config.seed.title'), sub: t('benchmark.config.seed.sub'), note: <Note>{t('benchmark.config.seed.note')}</Note>,
    side: (
      <span className="flex items-center gap-1.5 self-center rounded-[5px] border px-2 py-0.5 font-mono text-muted-foreground text-xs">
        <LockIcon aria-hidden="true" className="size-3" />{t('benchmark.config.seed.hash', { hash: experiment.seedHash.slice(0, HASH_CHARS) })}
      </span>
    ),
  };
}

// One per experiment (spec, "Workspace"): another workspace is a new experiment, so no trocar
const WorkspaceRow = ({ workspace }: { workspace: string }) => (
  <Row label={L.workspace()} hint={t('benchmark.config.seed.workspace.hint')} side={t('benchmark.config.seed.workspaceSide')}>
    <Pill><WorkspaceSquare name={workspace} />{workspace}</Pill>
  </Row>
);

// #1087: all or nothing, the same for every arm; the paths are the workspace's current ones, which each run reads when it is prepared
function NestedRow({ seed }: { seed: BenchSeed }) {
  const paths = useNestedRepos(seed.workspace);
  return (
    <Row label={L.nested()} hint={t('benchmark.config.seed.nested.hint')}>
      {seed.withNestedRepos
        ? <><Pill>{t('benchmark.config.seed.nestedOn')}</Pill>{paths.map((path) => <Pill key={path} isMono>{path}</Pill>)}</>
        : <Pill>{t('benchmark.config.off')}</Pill>}
    </Row>
  );
}

// #1100: the suite the evaluation runs on each run's branch; no command, no suite
function TestsRow({ tests }: { tests: BenchSeed['tests'] }) {
  return (
    <Row label={L.tests()} hint={t('benchmark.config.seed.tests.hint')}>
      {tests.command === ''
        ? <Pill>{t('benchmark.config.off')}</Pill>
        : <><Pill isMono>{tests.command}</Pill><Pill>{durationText(tests.timeoutMs)}</Pill></>}
    </Row>
  );
}

function SeedRows({ experiment }: { experiment: Experiment }) {
  const { seed } = experiment;
  const { command, url, files } = seed.sample;
  const entryPill = (entry: string) => <EntryPill entry={entry} />;
  return (
    <>
      <WorkspaceRow workspace={seed.workspace} />
      <Row label={L.commit()} hint={t('benchmark.config.seed.commit.hint')}>
        <Pill isMono>{commitText(seed)}</Pill><Pill>{t('benchmark.config.seed.origin')}</Pill>
      </Row>
      <NestedRow seed={seed} />
      <Row label={L.reference()} hint={t('benchmark.config.seed.reference.hint')}>
        <Values texts={seed.reference} pillOf={entryPill} />
      </Row>
      <Row label={L.sample()} hint={t('benchmark.config.seed.sample.hint')}>
        <Values texts={[...files, command, url].filter((text) => text !== '')} pillOf={entryPill} />
      </Row>
      <TestsRow tests={seed.tests} />
      <Row label={L.scenarios()} hint={t('benchmark.config.seed.scenarios.hint')}><Pill>{scenariosText(seed.scenarios)}</Pill></Row>
    </>
  );
}

function ScenarioRows({ scenarios, onChange }: { scenarios: BenchScenario[]; onChange(next: BenchScenario[]): void }) {
  const set = (i: number, patch: Partial<BenchScenario>): void => onChange(scenarios.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  return (
    <span className="flex w-full flex-col gap-2">
      {scenarios.map((s, i) => {
        const n = i + 1;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: ids are editable (blank or repeated while typing), so the position is the only stable key
          <fieldset key={i} aria-label={t('benchmark.config.seed.scenario', { n })} className="grid grid-cols-[4.5rem_minmax(0,1fr)_2rem] items-start gap-2">
            <Field label={t('benchmark.config.seed.scenarioId', { n })} value={s.id} onChange={(id) => set(i, { id })} className="w-full font-mono" />
            <span className="flex flex-col gap-1">
              <Field label={t('benchmark.config.seed.scenarioTitle', { n })} value={s.title} onChange={(title) => set(i, { title })} className="w-full" />
              <Textarea aria-label={t('benchmark.config.seed.scenarioText', { n })} rows={2} value={s.text} onChange={(e) => set(i, { text: e.target.value })} className="text-xs" />
            </span>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={t('benchmark.config.seed.scenarioRemove', { n })} onClick={() => onChange(scenarios.filter((_, j) => j !== i))}><XIcon /></Button>
          </fieldset>
        );
      })}
      <Button type="button" variant="ghost" size="xs" className="self-start" onClick={() => onChange([...scenarios, { id: nextScenarioId(scenarios), title: '', text: '' }])}>
        {t('benchmark.config.seed.scenarioAdd')}
      </Button>
    </span>
  );
}

// A 404 unknown_path names the entry first in its message: the form shows the copy under the list that holds it, never the route's words
function missingOf(err: unknown, seed: BenchSeed): { path: string; list: EntryList } | undefined {
  const { error, message = '' } = refusalOf(err);
  const path = [...seed.reference, ...seed.sample.files].find((entry) => message.startsWith(`${entry} `));
  if (error !== 'unknown_path' || path === undefined) return undefined;
  return { path, list: seed.reference.includes(path) ? 'reference' : 'files' };
}

const seedOf = (draft: BenchSeed, timeoutMs: number): BenchSeed => ({
  ...draft, commit: draft.commit.trim(), scenarios: draft.scenarios.map((s) => ({ ...s, id: s.id.trim() })),
  tests: { command: draft.tests.command.trim(), timeoutMs },
});

interface TimeoutMinutes { text: string; setText(text: string): void; ms: number | undefined }
// #1100: the minutes as typed; an untouched field keeps the stored ms, which benchmark_draft may have set off the minute
function useTimeoutMinutes(stored: number, edit: SectionEdit): TimeoutMinutes {
  const [text, setText] = useDraft(() => minutesText(stored), edit);
  return { text, setText, ms: text === minutesText(stored) ? stored : minutesMs(text) };
}

function TestsFields({ command, minutes, onCommand }: { command: string; minutes: TimeoutMinutes; onCommand(command: string): void }) {
  return (
    <Row label={L.tests()} hint={t('benchmark.config.seed.tests.hint')}>
      <Field label={t('benchmark.config.seed.testsCommand')} value={command} onChange={onCommand} className="w-56 font-mono" />
      <span className="flex items-center gap-1 text-muted-foreground text-xs">
        <Field label={t('benchmark.config.seed.testsTimeout')} value={minutes.text} onChange={minutes.setText} className="w-14" error={minutes.ms === undefined ? t('benchmark.config.error.positive') : undefined} />
        {t('benchmark.config.unit.min')}
      </span>
    </Row>
  );
}

function SeedForm({ experiment, edit }: SeedProps) {
  const [draft, setDraft] = useDraft(() => experiment.seed, edit);
  const [missing, setMissing] = useState<{ path: string; list: EntryList }>();
  const { isSaving, save } = useSave(experiment.id, edit);
  const minutes = useTimeoutMinutes(experiment.seed.tests.timeoutMs, edit);
  const set = (patch: Partial<BenchSeed>): void => setDraft({ ...draft, ...patch });
  const setSample = (patch: Partial<BenchSeed['sample']>): void => set({ sample: { ...draft.sample, ...patch } });
  const isCommitValid = COMMIT_SHA.test(draft.commit.trim());
  const areScenariosValid = scenarioIdsValid(draft.scenarios);
  const unknown = (list: EntryList): string | undefined => (missing?.list === list ? t('benchmark.config.seed.unknownPath', { path: missing.path }) : undefined);
  const onRefusal = (err: unknown): boolean => { const found = missingOf(err, draft); setMissing(found); return found !== undefined; };
  const fork = experiment.rounds.length > 0 ? { notice: t('benchmark.config.seed.forkNotice'), saveLabel: t('benchmark.config.seed.saveAsNew') } : {};
  const entries = { experimentId: experiment.id };
  return (
    <Section {...seedHead(experiment, edit)} foot={<EditFoot edit={edit} isValid={isCommitValid && areScenariosValid && minutes.ms !== undefined} isSaving={isSaving} onSave={() => void save('seed', seedOf(draft, minutes.ms ?? draft.tests.timeoutMs), onRefusal)} {...fork} />}>
      <WorkspaceRow workspace={draft.workspace} />
      <Row label={L.commit()} hint={t('benchmark.config.seed.commit.hint')}>
        <Field label={L.commit()} value={draft.commit} onChange={(commit) => set({ commit })} className="w-80 font-mono" error={isCommitValid ? undefined : t('benchmark.config.error.commit')} />
      </Row>
      <Row label={L.nested()} hint={t('benchmark.config.seed.nested.hint')}>
        <Switch aria-label={L.nested()} checked={draft.withNestedRepos} onCheckedChange={(withNestedRepos) => set({ withNestedRepos })} />
      </Row>
      <Row label={L.reference()} hint={t('benchmark.config.seed.reference.hint')}><SeedEntries {...entries} label={L.reference()} entries={draft.reference} onChange={(reference) => set({ reference })} error={unknown('reference')} /></Row>
      <Row label={L.sample()} hint={t('benchmark.config.seed.sample.hint')}>
        <SeedEntries {...entries} label={L.sample()} entries={draft.sample.files} onChange={(files) => setSample({ files })} error={unknown('files')} />
        <Field label={t('benchmark.config.seed.command')} value={draft.sample.command} onChange={(command) => setSample({ command })} className="w-56 font-mono" />
        <Field label={t('benchmark.config.seed.url')} value={draft.sample.url} onChange={(url) => setSample({ url })} className="w-56 font-mono" />
      </Row>
      <TestsFields command={draft.tests.command} minutes={minutes} onCommand={(command) => set({ tests: { ...draft.tests, command } })} />
      <Row label={L.scenarios()} hint={t('benchmark.config.seed.scenarios.hint')}>
        <ScenarioRows scenarios={draft.scenarios} onChange={(scenarios) => set({ scenarios })} />
        {!areScenariosValid && <FieldError>{t('benchmark.config.error.scenarioIds')}</FieldError>}
      </Row>
    </Section>
  );
}

/** seed (#463): the problem, the same for every arm; saving it on an experiment with rounds forks a new draft (root design, "Hashes"). */
export function SeedSection({ experiment, edit }: SeedProps) {
  if (edit.isOpen) return <SeedForm experiment={experiment} edit={edit} />;
  return <Section {...seedHead(experiment, edit)}><SeedRows experiment={experiment} /></Section>;
}
