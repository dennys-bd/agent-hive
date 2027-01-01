import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCALE, MESSAGES, setLanguage, workerEventText, statusText, t, tPlural } from '../src/ui/i18n.js';

test('pt and en have exactly the same keys and no empty text', () => {
  const en = Object.keys(MESSAGES.en).sort();
  assert.deepEqual(Object.keys(MESSAGES.pt).sort(), en);
  assert.ok(en.length > 60, `only ${en.length} keys`);
  for (const language of ['pt', 'en'] as const) {
    for (const [key, text] of Object.entries(MESSAGES[language])) assert.ok(text.trim().length > 0, `${language}.${key} is empty`);
  }
  assert.deepEqual(LOCALE, { pt: 'pt-BR', en: 'en-US' });
});

test('statusText and workerEventText follow the language: tool shows the detail, waiting prefixes it', () => {
  setLanguage('pt');
  assert.equal(statusText('empty'), 'vazio');
  assert.equal(statusText('waiting'), 'esperando você');
  assert.equal(statusText('approval'), 'review');
  assert.equal(statusText('external'), 'espera externa');
  assert.equal(workerEventText({ kind: 'starting' }), 'iniciando');
  assert.equal(workerEventText({ kind: 'tool', detail: 'Bash: pnpm test' }), 'Bash: pnpm test');
  assert.equal(workerEventText({ kind: 'waiting', detail: 'permission_prompt' }), 'aguardando: permission_prompt');
  assert.equal(workerEventText({ kind: 'turn' }), 'turno encerrado');
  assert.equal(workerEventText({ kind: 'continuing' }), 'continuando na mesma sessão');
  assert.equal(workerEventText({ kind: 'ask' }), 'perguntou');
  assert.equal(t('task.setupStep', { detail: 'RUN pnpm install' }), 'preparando: RUN pnpm install'); // #351: the task's, no longer a worker event
  assert.equal(workerEventText({ kind: 'background', detail: '2' }), 'em segundo plano: 2'); // #367
  setLanguage('en');
  assert.equal(statusText('working'), 'working');
  assert.equal(statusText('waiting'), 'waiting for you');
  assert.equal(statusText('approval'), 'review');
  assert.equal(statusText('external'), 'external wait');
  assert.equal(workerEventText({ kind: 'prompt' }), 'prompt sent');
  assert.equal(workerEventText({ kind: 'tool', detail: 'Bash: pnpm test' }), 'Bash: pnpm test');
  assert.equal(workerEventText({ kind: 'waiting', detail: 'idle_prompt' }), 'waiting: idle_prompt');
  assert.equal(workerEventText({ kind: 'pr' }), 'PR open');
  assert.equal(workerEventText({ kind: 'continuing' }), 'continuing in the same session');
  assert.equal(workerEventText({ kind: 'ask' }), 'asked');
  assert.equal(t('task.setupStep', { detail: 'COPY .env' }), 'preparing: COPY .env');
  assert.equal(workerEventText({ kind: 'background', detail: '1' }), 'in the background: 1');
  assert.equal(workerEventText({ kind: 'tool' }), '', 'a tool event without a summary shows nothing');
});

test('t fills {placeholders} from vars and leaves the text alone otherwise', () => {
  setLanguage('en');
  assert.equal(t('header.workers', { active: 1, max: 2 }), 'workers 1/2');
  assert.equal(t('settings.rules.error', { n: 3, source: 'x' }), 'rule 3 (x): set a percentage 0–100, a consequence and its value');
  assert.equal(t('settings.rules.measure.session'), 'session window (5h)');
  assert.equal(t('footer.rule.cap', { n: 4 }), 'max 4 workers');
  assert.equal(t('task.blockedBy', { ids: '4, 5' }), 'blocked by 4, 5');
  assert.equal(t('stage.resetSourceOrder'), 'reset to source order');
  assert.equal(t('stage.actions'), 'stage actions');
  assert.equal(t('task.drag'), 'drag to reorder');
  assert.match(t('settings.stages.prompt.hint'), /\{id\}/, 'no vars: literal braces stay');
  assert.equal(t('settings.stages.error', { n: 2 }), 'stage 2: enter a name and, if set, max. workers ≥ 0 and an after like "30m", "12h" or "5d"');
  assert.match(t('settings.stages.maxWorkers.hint'), /a later stage takes a free worker first/); // #316, #524: moved from the removed help paragraph
  assert.doesNotMatch(t('settings.stages.maxWorkers.hint'), /weight/i);
  assert.equal(t('limits.at', { other: 'x' }), 'read at {time}', 'an unknown placeholder stays');
  setLanguage('pt');
  assert.equal(t('settings.section.rules.hint'), 'tokens, uso, revezamentos'); // #526, #803: the screen's nav
  assert.equal(t('settings.stages.error', { n: 2 }), 'etapa 2: informe nome e, se preenchidos, máx. workers inteiro ≥ 0 e depois de como "30m", "12h" ou "5d"');
  assert.match(t('settings.stages.maxWorkers.hint'), /etapa mais adiante pega o worker livre primeiro/);
  assert.doesNotMatch(t('settings.stages.maxWorkers.hint'), /peso/i);
  assert.equal(t('header.workers', { active: 1, max: 2 }), 'workers 1/2');
  assert.equal(t('settings.rules.error', { n: 3, source: 'x' }), 'regra 3 (x): preencha um percentual 0–100, uma consequência e o valor');
  assert.equal(t('settings.rules.effect.maxWorkers'), 'limitar workers a');
  assert.equal(t('signal.locked', { rules: 'sessão ≥ 80%' }), 'travado pela regra: sessão ≥ 80%');
});

test('the flow and stage keys exist in both languages', () => {
  for (const key of ['task.missing', 'task.keep', 'task.close', 'stage.missing', 'stage.closeMissing', 'confirm.closeMissing', 'confirm.closeMissingAll', 'confirm.closeMissingRunning', 'confirm.title.closeTask', 'confirm.title.closeTasks']) assert.equal(key in MESSAGES.en || key in MESSAGES.pt, false, key); // #568
  for (const key of ['task.start', 'task.freeSession', 'confirm.close', 'confirm.deleteActivity', 'detail.deleteActivity', 'detail.deleteActivityBlocked.running', 'detail.deleteActivityBlocked.deleting', 'detail.deleteActivityBlocked.nothingToDelete', 'confirm.forceDeleteActivity', 'task.force', 'settings.stages', 'settings.stages.add', 'settings.stages.error', 'flow.end', 'flow.node.list', 'flow.list.footer', 'activity.delete', 'task.delete', 'settings.stages.action', 'settings.stages.action.prompt', 'settings.stages.action.deleteActivity', 'settings.stages.after', 'settings.rules.from', 'settings.rules.value', 'settings.group.rules.hint', 'settings.rules.measure', 'settings.rules.now', 'settings.rules.caption', 'settings.rules.measure.week', 'settings.rules.effect', 'settings.rules.effect.maxWorkers', 'settings.rules.effect.signal', 'settings.rules.effect.stageWorkers', 'settings.baseBranch', 'settings.baseBranch.auto', 'settings.baseBranch.hint', 'signal.locked', 'maxWorkers.locked', 'footer.rules', 'footer.paused', 'pause.title', 'pause.resume', 'settings.section.maintenance', 'worktrees.empty', 'worktrees.noTask', 'worktrees.detached', 'worktrees.deleteActivityFailed', 'worktrees.cleanOrphans', 'worktrees.removed', 'worktrees.refused', 'worktrees.hint', 'worktrees.remove', 'confirm.removeOrphanWorktree', 'confirm.cleanOrphans'] as const) {
    assert.ok(MESSAGES.en[key].length > 0 && MESSAGES.pt[key].length > 0, key);
  }
  for (const key of ['task.markManual', 'task.unmarkManual', 'task.cleanup', 'task.manual', 'task.noProject']) {
    assert.equal(key in MESSAGES.en || key in MESSAGES.pt, false, `${key} is gone (#542)`);
  }
  assert.equal('setup.stages.weight' in MESSAGES.en || 'setup.stages.weight' in MESSAGES.pt, false, 'setup.stages.weight is gone (#316)');
  const retired = (key: string): boolean => key.split('.')[0] === 'column';
  assert.equal([...Object.keys(MESSAGES.en), ...Object.keys(MESSAGES.pt)].some(retired), false, 'no key keeps the column prefix (#316, #542, #572)');
  for (const key of ['setup.terminal', 'setup.terminal.internal', 'setup.terminal.fallback', 'focus.attach']) assert.equal(key in MESSAGES.en || key in MESSAGES.pt, false, `${key} is gone (#378)`);
  assert.equal('queue.title' in MESSAGES.en, false, 'the queue panel is gone');
  assert.equal('event.paused' in MESSAGES.en, false);
  assert.equal('setup.rules.signal' in MESSAGES.en, false, 'the signal is a consequence now');
  for (const key of ['setup.rules.source', 'setup.rules.addEffect', 'setup.rules.stageSignal'] as const) assert.equal(key in MESSAGES.en, false, `${key}: one consequence per row (#512)`);
  for (const key of ['setup.rules.measuredIn', 'setup.ladder.label']) assert.equal(key in MESSAGES.en || key in MESSAGES.pt, false, `${key} is gone (#526)`);
  assert.equal('confirm.kill' in MESSAGES.en, false, 'the action is close now');
  assert.equal('confirm.raiseMax' in MESSAGES.en, false, 'a start over the cap needs no approval (#116)');
  assert.equal(MESSAGES.en['confirm.deleteActivity'].includes('too'), false, 'close no longer asks about the worktree (#182); task.remove is back only as the local task remove (#132)');
  assert.equal('detail.removeWorktree' in MESSAGES.en, false, 'renamed detail.deleteActivity: the detail button is the delete activity (#210)');
  for (const key of ['task.createWorktree', 'session.claudeNew', 'session.resume']) {
    assert.equal(key in MESSAGES.en, false, `${key}: a manual task starts in one popup now (#237)`);
  }
  for (const key of ['card.session', 'task.session', 'slot.approvalLeft', 'terminal.panel.kind.shell']) assert.equal(key in MESSAGES.en || key in MESSAGES.pt, false, `${key}: the glossary's name now (#570)`);
  assert.deepEqual(
    [MESSAGES.en['start.mode.free'], MESSAGES.pt['start.mode.free'], MESSAGES.en['terminal.panel.kind.terminal'], MESSAGES.pt['terminal.panel.kind.terminal']],
    ['free session', 'sessão livre', 'terminal', 'terminal'],
    'free session, not open session; terminal, not shell (#570)',
  );
  assert.ok(MESSAGES.en['worker.approvalLeft'].length > 0 && MESSAGES.pt['worker.approvalLeft'].length > 0);
  assert.deepEqual([MESSAGES.en['detail.deleteActivity'], MESSAGES.pt['detail.deleteActivity']], ['delete activity', 'excluir atividade']); // the delete activity confirm's button (#573)
  for (const key of ['confirm.deleteActivity', 'confirm.cleanOrphans'] as const) assert.equal(/sessions? (of the tasks that own them )?are deleted/.test(MESSAGES.en[key]), false, `${key}: the task keeps its session (#210)`);
  // #524: the help paragraph is gone; what it said about delete activity and about archive/remove/delete now lives on the fields that describe
  // them. The paragraph's "cleanup retries" detail is dropped on purpose, per the issue.
  // them. The paragraph's "delete activity retries" detail is dropped on purpose, per the issue.
  assert.equal('settings.stages.hint' in MESSAGES.en || 'settings.stages.hint' in MESSAGES.pt, false, 'the help paragraph became field hints (#524)');
  assert.match(MESSAGES.en['settings.stages.action.deleteActivity.hint'], /never uses force/);
  assert.match(MESSAGES.pt['settings.stages.action.deleteActivity.hint'], /nunca usa force/);
  assert.match(MESSAGES.pt['settings.stages.exit.actionsHint'], /tiram a tarefa do Hive/); // #286
  assert.match(MESSAGES.en['settings.stages.exit.actionsHint'], /take the task out of the Hive/);
  assert.match(MESSAGES.en['settings.stages.exit.actionsHint'], /delete deletes the issue for good/); // #823: the hint shows for a Jira source too
  assert.match(MESSAGES.pt['settings.stages.exit.actionsHint'], /apagar apaga a issue, sem volta/);
  for (const language of ['en', 'pt'] as const) assert.doesNotMatch(MESSAGES[language]['settings.stages.exit.actionsHint'], /GitHub/, language);
  assert.deepEqual(['archive', 'remove', 'close', 'delete'].map((a) => MESSAGES.pt[`settings.stages.finish.${a}` as keyof typeof MESSAGES.pt]), ['arquivar', 'remover da source', 'fechar', 'apagar'], 'the sai block\'s words (#515)');
});

test('no copy says board in either language, and no key keeps the board prefix (#703)', () => {
  for (const language of ['en', 'pt'] as const) {
    const saying = Object.entries(MESSAGES[language]).filter(([, text]) => /\bboard\b/i.test(text)).map(([key]) => key);
    assert.deepEqual(saying, [], language);
    assert.deepEqual(Object.keys(MESSAGES[language]).filter((key) => key.split('.')[0] === 'board'), [], `${language}: board.title is gone`);
  }
  assert.deepEqual([MESSAGES.en['settings.back'], MESSAGES.pt['settings.back']], ['back', 'voltar'], 'the button returns to whichever view was open (#510)');
});

test('the agent copy (#516): neutral delete activity texts, the execution hint, the new keys in both languages; no copy names Claude: every agent is named from AGENTS (#516, #925)', (ctx) => {
  ctx.after(() => setLanguage('en'));
  for (const language of ['pt', 'en'] as const) {
    for (const key of ['confirm.deleteActivity.session', 'settings.deleteActivity.session', 'settings.deleteActivity.transcripts.hint'] as const) assert.doesNotMatch(MESSAGES[language][key], /claude/i, `${language}.${key}`);
    const naming = Object.entries(MESSAGES[language]).filter(([, text]) => /claude/i.test(text)).map(([key]) => key);
    assert.deepEqual(naming, [], language);
  }
  assert.deepEqual([MESSAGES.pt['settings.section.execution.hint'], MESSAGES.en['settings.section.execution.hint']], ['agentes, contas, branches', 'agents, accounts, branches'], '#964: the nav names the accounts card');
  setLanguage('pt');
  assert.equal(t('settings.agent.offPath'), 'fora do PATH');
});

test('the agents card reads as the handoff writes it (#482)', () => {
  assert.deepEqual(
    ['settings.agents', 'settings.agents.makeDefault', 'settings.agents.enabled', 'settings.agents.lockedDefault', 'settings.agents.args.none'].map((k) => MESSAGES.pt[k as keyof typeof MESSAGES.pt]),
    ['agentes', 'tornar padrão', 'habilitado', 'o agente padrão fica habilitado', 'nenhum'],
  );
  assert.equal(MESSAGES.pt['settings.agents.disabled'], 'desabilitado: etapas e sessões não oferecem o {agent}');
  assert.equal(MESSAGES.pt['settings.agents.missing'], 'não instalado · o Hive procura {agent} no PATH ao abrir');
  assert.equal(MESSAGES.pt['settings.agents.hint'], 'o modelo e os argumentos de toda execução que não escolhe outros · cada etapa pode trocar em');
});

test('the main process texts follow the language: the Quit / Restart confirmation, its buttons, the menu lines (#242)', (ctx) => {
  ctx.after(() => setLanguage('en'));
  setLanguage('pt');
  assert.equal(t('main.confirm.quit'), 'Sair vai parar este trabalho. Sair mesmo assim?');
  assert.equal(t('main.confirm.restart'), 'Reiniciar vai parar este trabalho. Reiniciar mesmo assim?');
  assert.equal(t('main.confirm.unknown'), 'O Hive não conseguiu listar o que está executando.');
  assert.deepEqual([t('main.quit'), t('main.restart'), t('main.cancel'), t('main.settings')], ['Sair', 'Reiniciar', 'Cancelar', 'Configurações…']);
  assert.equal(t('main.signalHeld', { signal: 'Red' }), 'Sinal: Red (regra de uso)', 'the signal name is never translated');
  setLanguage('en');
  assert.equal(t('main.confirm.quit'), 'Quitting stops this work. Quit anyway?');
  assert.equal(t('main.confirm.restart'), 'Restarting stops this work. Restart anyway?');
  assert.equal(t('main.confirm.unknown'), 'The Hive could not list what is running.');
  assert.deepEqual([t('main.status.blocked'), t('main.noWorkers'), t('main.menu.front')], ['Hive can\'t start', 'No workers running', 'Bring All to Front']);
});

test('the execution copy (#527)', () => {
  assert.deepEqual(
    [
      MESSAGES.pt['settings.approvalMinutes.hint'], MESSAGES.pt['settings.shutdownIdle.hint'], MESSAGES.pt['settings.group.branches.hint'],
      MESSAGES.pt['settings.deleteActivity'], MESSAGES.pt['settings.deleteActivity.hint'], MESSAGES.pt['settings.branch.insert'],
    ],
    [
      'quanto tempo o worker que espera aprovação fica aberto. só segura se a próxima etapa tiver vaga; depois disso, fecha e a tarefa continua esperando.',
      'só para tarefas com "desligar" armado: fecha o worker que ficou parado, esperando resposta.',
      'usados quando a etapa executa sozinha · ao iniciar uma tarefa na mão, o diálogo pergunta',
      'excluir atividade',
      'sempre a worktree (e antes as dos repos aninhados dela, só quando nada nelas ficou sem commit), o branch local e os terminais · o branch remoto e a memória do agente nunca são tocados',
      'inserir',
    ],
  );
  assert.ok(!('settings.branch.hint' in MESSAGES.en) && !('settings.branch.hint' in MESSAGES.pt));
  assert.equal(MESSAGES.pt['settings.baseBranch.hint'], 'de onde partem as worktrees que os workers criam · vazio = a branch padrão do repositório base'); // #854: the handoff's hint
});

test('the glossary sweep (#573): no settings-screen setup. key and no limits, ladder or delete activity key; no string saying limits, queue / fila, delete activity / limpar / limpeza, remove worktree or a masculine worktree', () => {
  const keys = Object.keys(MESSAGES.en);
  assert.deepEqual(keys.filter((key) => key.startsWith('setup.') || /ladder|cleanup|removeWorktree|settings\.section\.limits/.test(key)), []);
  // clearing, not deleting an activity: a session's limpar (#304), the console's and the terminal's, a stage's filter (#374), a field's value (#686),
  // a stage's clear-session switch (#494)
  const CLEAR: readonly string[] = ['detail.clearSession', 'console.clear', 'shortcuts.clear', 'stage.clearFilter', 'field.clear', 'settings.stages.clearSession.hint', 'settings.stages.clearSession.noPrompt'];
  // an experiment's clean up (#1110): the benchmark's own word for removing what its finished runs left, not a delete activity's
  const CLEAN_EXPERIMENT: readonly string[] = ['settings.cleanExperiment', 'benchmark.header.clean', 'benchmark.header.cleaning', 'benchmark.header.cleanNone', 'benchmark.header.cleanArchive'];
  // a benchmark run waiting for its round, na fila (#465, benchmark.hv.html): not a stage's order, which the glossary keeps off queue
  const QUEUED_RUN: readonly string[] = ['benchmark.execution.sub.queued', 'benchmark.execution.sub.queuedAfter', 'benchmark.execution.state.queued'];
  // a check waiting for a runner, GitHub's own queue and the stage key queueTimeout (#598): not a stage's order either
  const RUNNER_QUEUE: readonly string[] = ['settings.stages.ci.queueTimeout', 'settings.error.queueTimeout'];
  const retired: Record<'en' | 'pt', RegExp[]> = {
    en: [/\blimits\b/, /\bqueue[ds]?\b/i, /\bclean(?:ing)? ?up\b/i, /\bremove (?:the )?worktree\b/i, /\bapproval only\b/i, /\bwait for CI\b/i], // #1191: the retired gate and wait-for-CI action
    pt: [
      /\blimites\b/i, /\bfila\b/i, /enfileir/i, /\blimpar\b/i, /\blimpeza\b/i, /\blimpo\b/i,
      /\b(?:o|os|um|uns|do|dos|no|nos|num|ao|aos|pelo|esse|este|desse|deste|nesse|neste)\s+worktrees?\b/i, /\bworktrees?\s+(?:novos?|órfãos?|preparados?)\b/i, /só aprovação/i, /\baguardar CI\b/i,
    ],
  };
  for (const language of ['en', 'pt'] as const) {
    const found = Object.entries(MESSAGES[language]).filter(([key, text]) => !CLEAR.includes(key) && !CLEAN_EXPERIMENT.includes(key) && !QUEUED_RUN.includes(key) && !RUNNER_QUEUE.includes(key) && retired[language].some((word) => word.test(text))).map(([key]) => key);
    assert.deepEqual(found, [], language);
  }
});

test('the restart dialog\'s copy (#580): both languages, the commit count by number, and the Portuguese branch sentence says etapa', (ctx) => {
  ctx.after(() => setLanguage('en'));
  setLanguage('pt');
  assert.deepEqual(
    [t('restart.title', { stage: 'dev' }), t('restart.discards'), t('restart.returnsTo'), t('restart.keeps'), t('restart.confirm'), t('restart.and')],
    ['Reiniciar etapa dev', 'descarta', 'volta para', 'mantém', 'descartar e reiniciar', 'e'],
  );
  assert.equal(t('restart.lead'), 'o trabalho desta etapa é descartado e ela executa de novo com uma sessão nova.');
  assert.deepEqual([tPlural('restart.commits', 1, { n: 1 }), tPlural('restart.commits', 4, { n: 4 }), t('restart.session', { id: 'a42d1861' })], ['1 commit', '4 commits', 'sessão a42d1861']);
  assert.deepEqual(
    [t('restart.stageEnd', { stage: 'plan' }), t('restart.stageStart', { stage: 'dev' }), t('restart.results', { stages: 'backlog e plan' })],
    ['fim da etapa plan', 'início da etapa dev', 'resultados de backlog e plan'],
  );
  assert.doesNotMatch(MESSAGES.pt['restart.branch'], /estágio/);
  setLanguage('en');
  assert.deepEqual(
    [t('restart.title', { stage: 'dev' }), t('restart.lead'), t('restart.confirm'), t('restart.stageEnd', { stage: 'plan' })],
    ['Restart stage dev', 'This stage\'s work is discarded and it runs again in a new session.', 'discard and restart', 'end of stage plan'],
  );
});

test('the shortcut map\'s copy (#639): its title and its link to settings, in both languages, named as the glossary names them', () => {
  assert.deepEqual([MESSAGES.en['shortcutMap.title'], MESSAGES.pt['shortcutMap.title']], ['shortcuts', 'atalhos']);
  assert.deepEqual([MESSAGES.en['shortcutMap.edit'], MESSAGES.pt['shortcutMap.edit']], ['edit in settings › shortcuts', 'editar em configurações › atalhos']);
});

test('the editor pane\'s copy (#717, #818, #850): the IDE\'s keys and the retired abrir no editor are gone, and the pane\'s name is gone with its header', () => {
  for (const key of ['files.openInIde', 'editor.openInIde', 'editor.noIde', 'settings.ide']) assert.equal(key in MESSAGES.en, false, key);
  assert.equal('editor.title' in MESSAGES.en || 'editor.title' in MESSAGES.pt, false);
  for (const language of ['en', 'pt'] as const) assert.equal(Object.values(MESSAGES[language]).some((text) => /abrir no editor|open in editor|abrir na IDE|open in IDE/.test(text)), false, language);
});

test('the sessions table copy (#778): the rows the handoff got wrong say what the code does, the terminal row has its own options, and the sleep row takes the key as {keys}', () => {
  assert.deepEqual(
    [MESSAGES.pt['settings.sessions.sleepAll.sub'], MESSAGES.pt['settings.sessions.sleepAll.what'], MESSAGES.en['settings.sessions.sleepAll.what']],
    ['as sessões e os terminais de uma atividade', 'pede confirmação com mais de uma execução ou um terminal', 'asks first when there is more than one run or any terminal'],
  );
  assert.deepEqual(
    [MESSAGES.pt['settings.sessions.rateLimit.before'], MESSAGES.pt['settings.sessions.rateLimit.after'], MESSAGES.en['settings.sessions.rateLimit.after']],
    ['se o reset vier em até', 'min, espera; senão, para na hora com o erro', 'min, it waits; otherwise it stops at once with the error'],
  );
  assert.deepEqual(
    [MESSAGES.pt['settings.closeTab.terminal.keep'], MESSAGES.pt['settings.closeTab.terminal.sleep'], MESSAGES.en['settings.closeTab.terminal.keep'], MESSAGES.en['settings.closeTab.terminal.sleep']],
    ['manter executando: o terminal continua ativo', 'dormir: o terminal para e guarda a saída', 'keep running: the terminal stays active', 'sleep: the terminal stops and keeps its output'],
  );
  for (const language of ['pt', 'en'] as const) assert.match(MESSAGES[language]['settings.sessions.sleep.sub'], /\{keys\}$/, language);
  assert.equal('settings.closeTabNotice.hint' in MESSAGES.en || 'settings.closeTabNotice.hint' in MESSAGES.pt, false, 'the avisar column says it now (#778)');
});

test('the activity home\'s copy (#759): its subtitle, its block labels and its new-run label in both languages, aba and never tab in Portuguese', () => {
  const keys = ['center.empty.subtitle', 'center.empty.sessions', 'center.empty.terminals', 'center.empty.new'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'fechar uma aba não encerra a sessão. abra uma sessão desta atividade ou comece outra.', 'sessões · {n}', 'terminais · {n}', 'nova sessão em {activity}',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'closing a tab doesn\'t end its session. open one of this activity\'s sessions or start another.', 'sessions · {n}', 'terminals · {n}', 'new session in {activity}',
  ]);
});

test('Settings › editor\'s copy (#780): the language names and the new card in both languages; the per-workspace keys of #749 and the bar\'s save are gone', () => {
  for (const key of ['settings.format.supported', 'settings.format.supportedHint', 'settings.format.installed', 'settings.format.notInstalled', 'settings.format.custom', 'settings.format.customHint', 'settings.format.custom.add', 'settings.format.custom.col.name', 'editor.save', 'editor.saveUnformattedHint']) {
    assert.equal(key in MESSAGES.en, false, key);
  }
  assert.deepEqual([MESSAGES.en['editor.language.other'], MESSAGES.pt['editor.language.other']], ['other', 'outras']);
  assert.deepEqual([MESSAGES.en['settings.install.requires'], MESSAGES.pt['settings.install.requires']], ['requires {tool}', 'requer {tool}']);
});

test('a commands stage\'s progress, output link and failure read as the spec writes them, in both languages (#755)', () => {
  const keys = ['stageCommands.running', 'stageCommands.viewOutput', 'stageCommands.failed'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['executando {name} · {n}/{total}', 'ver saída', 'checks falharam: {list}']);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['running {name} · {n}/{total}', 'view output', 'checks failed: {list}']);
});

test('the commands stage\'s Settings copy reads as the spec and the per-workspace handoff write it, in both languages (#755)', () => {
  const keys = [
    'settings.stages.action.commands', 'settings.stages.commands', 'settings.stages.commands.add', 'settings.stages.commands.remove',
    'settings.stages.commands.hint', 'settings.stages.commands.stopOnFailure', 'settings.stages.commands.stopOnFailure.hint', 'settings.stages.commands.note',
    'settings.stages.commands.missingFails', 'settings.stages.commands.missingSkips', 'settings.stages.commands.onMissing', 'settings.stages.commands.onMissing.fail',
    'settings.stages.commands.onMissing.skip', 'settings.stages.commands.onMissing.fail.hint', 'settings.stages.commands.onMissing.skip.hint',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'executar comandos', 'comandos', '+ comando', 'remover comando {name}',
    'os comandos de workspaces › comandos, na ordem, na worktree · cada workspace executa o seu', 'parar no primeiro que falhar', 'senão executa todos e junta as saídas',
    'veredito pelo código de saída: todos 0 = "passou" · a saída de quem falhou entra em {result.commands.output}',
    'não existe em {workspace} · falha', 'não existe em {workspace} · pula', 'se o workspace não tiver um comando', 'falhar a etapa', 'pular o comando',
    'falha antes de executar qualquer comando, com "{comando} não existe em {workspace}" · a outra opção é pular o comando',
    'executa os que existem e registra "pulado · não existe em {workspace}" na tarefa · se nenhum existir, a etapa passa',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'run commands', 'commands', '+ command', 'remove command {name}',
    'the commands from workspaces › commands, in order, in the worktree · each workspace runs its own', 'stop at the first failure', 'otherwise runs all and joins the outputs',
    'verdict by exit code: all 0 = "passed" · the failing output goes into {result.commands.output}',
    'missing in {workspace} · fails', 'missing in {workspace} · skips', 'if the workspace lacks a command', 'fail the stage', 'skip the command',
    'fails before running any command, with "{command} missing in {workspace}" · the other option is to skip the command',
    'runs the ones that exist and logs "skipped · missing in {workspace}" on the task · if none exist, the stage passes',
  ]);
  assert.equal('settings.stages.commands.missing' in MESSAGES.en, false);
});

test('the per-workspace commands editor reads as the handoff writes it, in both languages; the enabled-in keys are gone (#755, #804)', () => {
  const keys = [
    'settings.commands.col.impls', 'settings.commands.all', 'settings.commands.others', 'settings.commands.addImpl', 'settings.commands.addImplFor', 'settings.commands.missing',
    'settings.commands.col.menu', 'settings.commands.stagesOnly', 'settings.commands.menu', 'settings.commands.removeImpl', 'settings.error.commandImpls',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'comando em cada workspace · revezamento', 'todos os workspaces', 'os demais workspaces', '+ workspace', 'adicionar workspace a {name}', 'não existe em {list}',
    'no menu', 'só etapas', '{name} no menu da tarefa', 'remover {name} de {workspace}', '{name} precisa de um comando em pelo menos um workspace',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'command in each workspace · semaphore', 'all workspaces', 'the other workspaces', '+ workspace', 'add a workspace to {name}', 'missing in {list}',
    'in menu', 'stages only', '{name} in the task menu', 'remove {name} from {workspace}', '{name} needs a command in at least one workspace',
  ]);
  for (const key of ['settings.commands.col.workspaces', 'settings.commands.col.command', 'settings.commands.workspaces', 'settings.commands.nowhere']) {
    assert.equal(key in MESSAGES.en || key in MESSAGES.pt, false, key);
  }
});

test('a failed CI\'s copy reads as the spec writes it, in both languages (#834)', () => {
  assert.equal(MESSAGES.pt['stageCi.failed'], 'CI falhou: {list}');
  assert.equal(MESSAGES.en['stageCi.failed'], 'CI failed: {list}');
});

test('the CI condition\'s Settings copy reads as the spec writes it, in both languages, and never says rodar (#834)', () => {
  const keys = [
    'settings.stages.ci.which', 'settings.stages.ci.which.required',
    'settings.stages.ci.which.all', 'settings.stages.ci.which.list', 'settings.stages.ci.checks.placeholder', 'settings.stages.ci.timeout', 'settings.stages.ci.timeout.placeholder',
    'settings.stages.ci.rerunOnce',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['quais checks', 'os obrigatórios da branch', 'todos', 'só estes', 'nome ou padrão', 'espera até', 'sem limite', 'executar de novo uma vez']);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['which checks', 'the branch\'s required ones', 'all', 'only these', 'name or pattern', 'waits up to', 'no limit', 're-run once']);
  for (const key of ['ci.from', 'ci.from.prChecks', 'ci.from.hint', 'ci.which.hint', 'ci.timeout.hint', 'ci.queueTimeout.hint']) { // #1187: the CI row has one source and one note
    assert.equal(`settings.stages.${key}` in MESSAGES.en || `settings.stages.${key}` in MESSAGES.pt, false, key);
  }
  const ours = Object.entries(MESSAGES.pt).filter(([key]) => key.startsWith('settings.stages.ci.') || key.startsWith('stageCi.'));
  assert.equal(ours.some(([, text]) => /\brod(ar|ando)\b/.test(text)), false);
});

test('the decomposition\'s confirm reads in both languages: criar issues, the counts with their plurals, the problems with their line (#865)', () => {
  setLanguage('pt');
  assert.equal(t('decomposition.create'), 'criar issues');
  assert.equal(`${tPlural('decomposition.issues', 5, { n: 5 })}, ${tPlural('decomposition.blockers', 3, { n: 3 })}`, '5 issues, 3 bloqueios');
  assert.equal(tPlural('decomposition.suggestions', 1, { n: 1 }), '1 sugestão fica de fora');
  assert.equal(t('decomposition.problem', { line: 12, message: 'x' }), 'linha 12: x');
  setLanguage('en');
  assert.equal(t('decomposition.create'), 'create issues');
  assert.equal(`${tPlural('decomposition.issues', 1, { n: 1 })}, ${tPlural('decomposition.blockers', 1, { n: 1 })}`, '1 issue, 1 blocker');
  assert.equal(t('decomposition.title'), 'Create issues');
});

test('the decomposition write\'s running state and failure toast read in both languages (#781)', () => {
  setLanguage('pt');
  assert.equal(t('decomposition.creating'), 'criando issues…');
  assert.equal(t('decomposition.running'), 'pode fechar: a criação continua em segundo plano e as issues aparecem em tarefas ao terminar. se algo falhar, um aviso aparece.');
  assert.equal(t('decomposition.recover'), 'As issues já criadas ficam: clique em "{button}" de novo para continuar de onde parou.');
  assert.equal(t('decomposition.failedTitle', { ref: '#678' }), 'A criação das issues de #678 parou');
  assert.equal(t('decomposition.failedTitle', { ref: 'HIVE-11' }), 'A criação das issues de HIVE-11 parou');
  assert.deepEqual([t('decomposition.reopen'), t('base.close')], ['reabrir', 'fechar']);
  setLanguage('en');
  assert.equal(t('decomposition.creating'), 'creating issues…');
  assert.equal(t('decomposition.failedTitle', { ref: '#678' }), 'Creating the issues of #678 stopped');
  assert.equal(t('decomposition.recover'), 'The issues created so far are kept: press "{button}" again to continue from where it stopped.');
  assert.deepEqual([t('decomposition.reopen'), t('base.close')], ['reopen', 'close']);
});

test('the decomposition dialog\'s hive variant reads in both languages (#784)', () => {
  setLanguage('pt');
  assert.deepEqual([t('decomposition.titleHive'), t('decomposition.createHive'), t('decomposition.creatingHive'), t('decomposition.entry')], ['Criar tarefas', 'criar tarefas', 'criando tarefas…', 'entra em']);
  assert.equal(`${tPlural('decomposition.tasks', 4, { n: 4 })}, ${tPlural('decomposition.blockers', 3, { n: 3 })}`, '4 tarefas, 3 bloqueios');
  assert.equal(tPlural('decomposition.tasks', 1, { n: 1 }), '1 tarefa');
  assert.equal(t('decomposition.runningHive'), 'pode fechar: a criação continua em segundo plano e as tarefas aparecem no fluxo ao terminar. se algo falhar, um aviso aparece.');
  assert.equal(t('decomposition.hiveFailed'), 'As tarefas não foram todas criadas. As já criadas ficam: clique em "{button}" de novo para continuar de onde parou.');
  assert.equal(t('decomposition.failedTitleHive', { ref: 'HIVE-11' }), 'A criação das tarefas de HIVE-11 parou');
  setLanguage('en');
  assert.deepEqual([t('decomposition.titleHive'), t('decomposition.createHive'), t('decomposition.creatingHive'), t('decomposition.entry')], ['Create tasks', 'create tasks', 'creating tasks…', 'enters at']);
  assert.equal(tPlural('decomposition.tasks', 1, { n: 1 }), '1 task');
  assert.equal(t('decomposition.runningHive'), 'You can close this: the creation goes on in the background and the tasks appear in the flow when it ends. If something fails, a notice shows.');
  assert.equal(t('decomposition.hiveFailed'), 'Not every task was created. The ones created so far are kept: press "{button}" again to continue from where it stopped.');
  assert.equal(t('decomposition.failedTitleHive', { ref: '#678' }), 'Creating the tasks of #678 stopped');
});

test('the running block\'s copy reads as the spec writes it, in both languages (#914)', () => {
  const keys = ['running.commands', 'running.stage', 'running.loop', 'running.silent', 'running.skipped', 'running.output', 'running.stop'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['executando checks', 'etapa {name}', 'volta {n}/{max}', 'sem saída há {n} min · {name}', 'pulado', 'ver saída', 'parar']);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['running checks', 'stage {name}', 'loop {n}/{max}', 'no output for {n} min · {name}', 'skipped', 'see output', 'stop']);
});

test('the tries and exhausted blocks\' copy reads as the spec writes it, in both languages (#916)', () => {
  const keys = [
    'tries.exhausted.title', 'tries.exhausted.text', 'tries.exhausted.gone', 'tries.exhausted.retry', 'tries.exhausted.move',
    'tries.exhausted.openSession', 'tries.exhausted.note', 'tries.section', 'tries.sectionOf', 'tries.line',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'tentativas esgotadas', '{stage} {trigger} {max} de {max} vezes e voltou para {destination} a cada vez. a tarefa parou aqui e espera você.',
    '{stage} esgotou as tentativas.', 'tentar de novo', 'mover para…', 'abrir sessão', 'tentar de novo zera o contador e executa {destination}.',
    'tentativas', 'tentativas · {trigger} {n}/{max}', '{n}/{max} ✕ {cause}',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'out of tries', '{stage} {trigger} {max} of {max} times and went back to {destination} each time. the task stopped here and waits for you.',
    '{stage} ran out of tries.', 'try again', 'move to…', 'open session', 'try again resets the counter and runs {destination}.',
    'tries', 'tries · {trigger} {n}/{max}', '{n}/{max} ✕ {cause}',
  ]);
});

test('a failed start\'s short messages, in both languages; the toggle says details (#945)', () => {
  assert.deepEqual([MESSAGES.en['start.failed.checkout_dirty'], MESSAGES.pt['start.failed.checkout_dirty']], [
    'the workspace has uncommitted changes: commit or stash them, then start again',
    'o workspace tem mudanças não commitadas: faça commit ou stash e inicie de novo',
  ]);
  assert.deepEqual([MESSAGES.en['start.failed.error'], MESSAGES.pt['start.failed.error']], ['the task could not start', 'a tarefa não pôde iniciar']);
  assert.deepEqual([MESSAGES.en['start.failed.details'], MESSAGES.pt['start.failed.details']], ['details', 'detalhes']);
});

test('the blockers add row\'s copy (#57): both languages, the handoff\'s Portuguese', () => {
  const keys = ['blockers.kind', 'blockers.blockedBy', 'blockers.blocking', 'blockers.search', 'blockers.addRef', 'blockers.suggestions'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['tipo', 'bloqueada por', 'bloqueia', '#número ou título…', 'adicionar {id}', 'sugestões']);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['type', 'blocked by', 'blocks', '#number or title…', 'add {id}', 'suggestions']);
});

test('the blockers section\'s copy (#57): both languages, the handoff\'s Portuguese, one line per route code', () => {
  const keys = ['blockers.add', 'blockers.closed', 'blockers.open', 'blockers.remove'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    '+ adicionar', 'fechada', 'aberta', 'remover {id}',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    '+ add', 'closed', 'open', 'remove {id}',
  ]);
  const codes = ['unknownItem', 'unknownRef', 'crossSource', 'self', 'cycle', 'refused', 'badRequest', 'unexpected'] as const;
  for (const code of codes) assert.ok(MESSAGES.en[`blockers.${code}`].length > 0 && MESSAGES.pt[`blockers.${code}`].length > 0, code);
  assert.deepEqual([MESSAGES.en['blockers.unexpected'], MESSAGES.pt['blockers.unexpected']], ['Unexpected error', 'Erro inesperado']);
});

test('issue › on the details panel\'s title row reads the same in both languages (#64)', () => {
  assert.equal(MESSAGES.en['detail.issueLink'], 'issue ›');
  assert.equal(MESSAGES.pt['detail.issueLink'], 'issue ›');
});

test('the pages\' properties column and its activity block are gone: the details panel draws them (#64)', () => {
  for (const key of ['issue.props', 'issue.activity', 'issue.openActivity']) assert.equal(key in MESSAGES.en || key in MESSAGES.pt, false, `${key} is gone (#64)`);
});

test('the this PR block\'s copy reads as the spec writes it, in both languages, the merged list by count (#66)', () => {
  const keys = ['pr.block.title', 'pr.block.position', 'pr.block.closes', 'pr.block.reviewer.resolved', 'pr.block.merge.ready', 'pr.block.base.waits', 'pr.block.closes.onMerge'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['this PR', '#{n} · {k}/{total} of the stack', 'closes', 'changes resolved', 'ready · {method}', 'waits for #{n}', 'on merge']);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['este PR', '#{n} · {k}/{total} da pilha', 'fecha', 'mudanças resolvidas', 'pronto · {method}', 'aguarda #{n}', 'ao fazer merge']);
  assert.deepEqual([MESSAGES.pt['pr.block.base.merged.one'], MESSAGES.pt['pr.block.base.merged.other']], ['{list} mergeado', '{list} mergeados']);
  assert.deepEqual([MESSAGES.en['pr.block.base.merged.one'], MESSAGES.en['pr.block.base.merged.other']], ['{list} merged', '{list} merged']);
  assert.deepEqual([MESSAGES.en['pr.others'], MESSAGES.pt['pr.others']], ['other PRs of the task', 'outros PRs da tarefa']);
});

test('the design pane\'s copy reads as the spec writes it, in both languages; the editor is named the editor pane (#109)', () => {
  const keys = [
    'design.tab', 'design.reloaded', 'design.viewport', 'design.viewport.natural', 'design.viewport.desktop', 'design.viewport.tablet', 'design.viewport.mobile',
    'design.zoomIn', 'design.zoomOut', 'design.fit', 'design.theme', 'design.theme.dark', 'design.theme.light', 'files.openInEditor',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    '{label} · Design {name}', 'reloaded · the agent changed {file} at {time}', 'viewport', 'natural', 'desktop', 'tablet', 'mobile',
    'zoom in', 'zoom out', '⌘0 fits to screen', 'design theme', 'dark', 'light', 'open in the editor pane',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    '{label} · Design {name}', 'recarregado · o agente alterou {file} às {time}', 'viewport', 'natural', 'desktop', 'tablet', 'mobile',
    'aumentar zoom', 'diminuir zoom', '⌘0 ajusta à tela', 'tema do design', 'escuro', 'claro', 'abrir no painel do editor',
  ]);
});

test('the workspace colour picker\'s copy (#78): both languages', () => {
  const keys = ['settings.workspaces.color', 'settings.workspaces.colorLabel', 'settings.workspaces.colors', 'settings.workspaces.customColor', 'settings.workspaces.presetColor'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['color', 'workspace color', 'colors', 'custom color', 'color {n}']);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['cor', 'cor do workspace', 'cores', 'outra cor', 'cor {n}']);
});

test('the design comments\' copy reads as the handoff writes it, in both languages (#113)', () => {
  const keys = [
    'design.comments', 'design.comments.toggle', 'design.comments.hide', 'design.tab.open', 'design.tab.resolved', 'design.area', 'design.composer.cancel',
    'design.status.draft', 'design.status.agent', 'design.status.replied', 'design.status.agentDone', 'design.status.you', 'design.status.confirmed',
    'design.action.delete', 'design.action.send', 'design.action.resolve', 'design.action.reply', 'design.action.reopen', 'design.action.confirm',
    'design.send.all.one', 'design.send.all.other', 'design.send.to', 'design.send.picked', 'design.send.new',
    'design.send.designer', 'design.send.newDesigner',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'comments', 'show or hide the comments', 'hide', 'open · {n}', 'resolved · {n}', 'area · {w}×{h}', 'esc cancels',
    'draft', 'with the agent · {session}', 'the agent replied', 'the agent marked it resolved', 'resolved by you', 'resolved by the agent · you confirmed',
    'delete', 'send', 'resolve', 'reply', 'reopen', 'confirm',
    'send {n} draft', 'send {n} drafts', 'to {session} · the session in focus', 'to {session} · picked', 'no session in focus · opens a new {agent} session in {activity}',
    'to {session} · the latest designer session', 'no designer session · opens a new one in {activity}',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'comentários', 'mostrar ou esconder os comentários', 'esconder', 'abertos · {n}', 'resolvidos · {n}', 'área · {w}×{h}', 'esc cancela',
    'rascunho', 'com o agente · {session}', 'o agente respondeu', 'o agente marcou como resolvido', 'resolvido por você', 'resolvido pelo agente · você confirmou',
    'excluir', 'enviar', 'resolver', 'responder', 'reabrir', 'confirmar',
    'enviar {n} rascunho', 'enviar {n} rascunhos', 'para {session} · a sessão em foco', 'para {session} · escolhida', 'nenhuma sessão em foco · abre uma sessão nova de {agent} em {activity}',
    'para {session} · a última sessão de designer', 'nenhuma sessão de designer · abre uma nova em {activity}',
  ]);
});

test('the header\'s usage keys are gone: the footer\'s usage group says usage.* (#223)', () => {
  for (const key of ['header.fiveHour', 'header.week', 'header.thirtyDay', 'header.refreshUsage']) assert.equal(key in MESSAGES.en || key in MESSAGES.pt, false, `${key} is gone (#223)`);
});

test('the power buttons\' titles read as the spec writes them, in both languages; the footer\'s shutting-down text, its cancel and the old toggle are gone (#226)', () => {
  const keys = ['power.keepAwake.off', 'power.keepAwake.on', 'power.shutdown.off', 'power.shutdown.on'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'keep awake: no sleep and the display stays on',
    'keeping awake: no sleep and the display stays on · click to turn off',
    'shut the computer down when every session finishes',
    'shutting down when the work ends · click to see what it waits for',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'manter ligado: sem hibernar e sem desligar a tela',
    'mantendo ligado: sem hibernar e sem desligar a tela · clique para desligar',
    'desligar o computador quando todas as sessões terminarem',
    'desligando quando o trabalho terminar · clique para ver o que falta',
  ]);
  for (const gone of ['footer.shuttingDown', 'footer.cancelShutdown', 'shutdown.toggle']) assert.equal(gone in MESSAGES.en, false, gone);
});

test('the rules button\'s and panel\'s copy reads as the spec writes it, in both languages; the signal stays its raw state (#224)', () => {
  const keys = [
    'footer.rules.none', 'footer.rules.more', 'footer.rules.title', 'footer.rules.stage', 'footer.rules.signal',
    'rules.panel.title', 'rules.panel.count', 'rules.panel.edit', 'rules.panel.close', 'rules.panel.binding', 'rules.panel.weaker', 'rules.panel.left', 'rules.panel.note',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'nenhuma ativa', '{first} +{n}', 'valendo: {effects}', '{stage} {n}', 'sinal {signal}',
    'regras de uso', '{n} regras · {fired} dispararam', 'editar…', 'fechar', 'valendo', 'disparou · menos restritiva', 'faltam {n}%',
    'vale a regra mais restritiva que disparou, em qualquer medida.',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'none active', '{first} +{n}', 'in force: {effects}', '{stage} {n}', 'signal {signal}',
    'usage rules', '{n} rules · {fired} fired', 'edit…', 'close', 'in force', 'fired · less restrictive', '{n}% to go',
    'the most restrictive fired rule wins, in any measure.',
  ]);
});

test('the confirmations\' copy (#75): sentence-case titles with no question mark, lowercase messages and buttons, in both languages; shutdown says the computer', () => {
  const titles = [
    'confirm.title.stopRun', 'confirm.title.deleteTask', 'confirm.title.trash',
    'confirm.title.discardEdits', 'confirm.title.discardSettings', 'confirm.title.deleteActivity', 'confirm.title.cleanOrphans',
    'confirm.title.deleteStages', 'confirm.title.sleep', 'confirm.title.shutdown', 'confirm.title.forceDelete', 'activities.deleteAll.title',
  ] as const;
  const lowercase = [
    'confirm.close', 'confirm.removeLocal', 'confirm.deleteActivity', 'confirm.deleteActivity.lead',
    'confirm.deleteActivity.nothing', 'confirm.removeOrphanWorktree', 'confirm.cleanOrphans', 'confirm.forceDeleteActivity', 'confirm.shutdown', 'confirm.shutdown.idle', 'confirm.shutdown.armed',
    'confirm.agentLost', 'editor.discardConfirm', 'settings.discard.message', 'settings.stages.deleteMoves.message', 'files.trashOne', 'files.trashMany',
    'activities.deleteAll.text', 'settings.cancel', 'detail.closeWorker', 'task.delete.confirm', 'files.trash',
    'editor.discard', 'detail.deleteActivity', 'activities.deleteAll.confirm', 'worktrees.cleanOrphans', 'settings.discard.confirm',
    'settings.stages.deleteMoves.confirm', 'task.force', 'session.sleep', 'shutdown.arm', 'shutdown.cancel',
  ] as const;
  for (const language of ['en', 'pt'] as const) {
    for (const key of titles) assert.match(MESSAGES[language][key], /^\p{Lu}[^?]*$/u, `${language}.${key}`);
    for (const key of lowercase) assert.match(MESSAGES[language][key], /^\p{Ll}/u, `${language}.${key}`);
  }
  assert.deepEqual(
    [MESSAGES.en['confirm.title.shutdown'], MESSAGES.en['confirm.shutdown'], MESSAGES.en['shutdown.arm']],
    ['Shut down when done', 'shut the computer down when this work ends?', 'shut down when done'],
  );
  assert.deepEqual(
    [MESSAGES.pt['confirm.title.shutdown'], MESSAGES.pt['confirm.shutdown'], MESSAGES.pt['shutdown.arm']],
    ['Desligar ao terminar', 'desligar o computador quando este trabalho terminar?', 'desligar ao terminar'],
  );
  assert.deepEqual([MESSAGES.en['confirm.title.forceDelete'], MESSAGES.pt['confirm.title.forceDelete']], ['Force the removal', 'Forçar remoção']);
  assert.deepEqual([MESSAGES.en['confirm.title.sleep'], MESSAGES.pt['confirm.title.sleep']], ['Sleep session', 'Dormir sessão']);
  assert.deepEqual([MESSAGES.en['confirm.title.cleanOrphans'], MESSAGES.pt['confirm.title.cleanOrphans']], ['Delete orphan worktrees', 'Apagar worktrees órfãs']);
});

test('the link confirm\'s copy (#75): a sentence-case title with no question mark, lowercase buttons; its own cancel is gone', () => {
  const keys = ['link.confirm.title', 'link.confirm.trust', 'link.confirm.open'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['Open link', 'always trust {host}', 'open']);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['Abrir link', 'sempre confiar em {host}', 'abrir']);
  assert.equal('link.confirm.cancel' in MESSAGES.en || 'link.confirm.cancel' in MESSAGES.pt, false);
});

test("the plugins update screen's copy reads as the handoff writes it, in both languages, the counts by number (#325)", () => {
  setLanguage('pt');
  assert.equal(t('plugins.update.title', { name: 'plan' }), 'a hive atualizou plan');
  assert.equal(tPlural('plugins.update.clean', 2, { n: 2 }), '2 mudanças entram sem conflito');
  assert.equal(tPlural('plugins.update.passages', 1, { n: 1 }), '1 trecho você editou e a hive também');
  assert.equal(tPlural('plugins.update.left', 1, { n: 1 }), '1 conflito por decidir · até lá o worker usa a sua versão atual');
  assert.deepEqual(
    [t('plugins.update.keepMine'), t('plugins.update.useHive'), t('plugins.update.later'), t('plugins.update.apply'), t('plugins.update.status.choose')],
    ['manter a minha', 'usar a da hive', 'depois', 'aplicar atualização', 'escolher abaixo'],
  );
  setLanguage('en');
  assert.equal(t('plugins.update.meta', { from: '0.14', to: '0.15' }), 'hive 0.14 → 0.15');
  assert.equal(tPlural('plugins.update.clean', 1, { n: 1 }), '1 change applies cleanly');
  assert.equal(tPlural('plugins.update.passages', 2, { n: 2 }), '2 passages were edited by you and by the hive');
  assert.equal(tPlural('plugins.update.left', 2, { n: 2 }), '2 conflicts left · until then the worker uses your current version');
});

test("the version menu's copy reads as the handoff writes it, in both languages; its dialog titles in sentence case (#320)", () => {
  setLanguage('pt');
  assert.deepEqual(
    [t('plugins.version.new', { name: 'mine' }), t('plugins.version.useIn'), t('plugins.version.rename'), t('plugins.version.alwaysAvailable'), t('plugins.version.hiveOriginal', { version: '0.15' })],
    ['nova versão a partir de mine…', 'usar em…', 'renomear', 'sempre disponível · não editável', 'original da hive 0.15'],
  );
  setLanguage('en');
  assert.deepEqual(
    [t('plugins.version.badName'), t('plugins.version.taken'), t('plugins.version.createFailed'), t('plugins.version.renameFailed')],
    ['a name is lowercase letters, digits and dashes', 'that name is taken', 'could not create the version', 'could not rename the version'],
  );
  for (const language of ['en', 'pt'] as const) {
    for (const key of ['plugins.version.newTitle', 'plugins.version.renameTitle'] as const) assert.match(MESSAGES[language][key], /^\p{Lu}[^?]*$/u, `${language}.${key}`);
  }
});

test("the based-on card's copy reads as the handoff writes it, in both languages (#320)", () => {
  setLanguage('pt');
  assert.deepEqual(
    [t('plugins.origin.link', { name: 'x' }), t('plugins.origin.openOn', { host: 'github.com' }), t('plugins.origin.bond'), t('plugins.origin.creditOnly')],
    ['baseada em x', 'abrir em github.com', 'vínculo', 'só crédito · a hive não acompanha mudanças'],
  );
  setLanguage('en');
  assert.deepEqual(
    [t('plugins.origin.link', { name: 'x' }), t('plugins.origin.openOn', { host: 'github.com' }), t('plugins.origin.bond'), t('plugins.origin.creditOnly')],
    ['based on x', 'open on github.com', 'link', 'credit only · the hive does not track changes'],
  );
});

test('the plugins design pass copy (#492): both languages', () => {
  const keys = [
    'plugins.origin.link', 'plugins.preview.label', 'plugins.list.hivePathVersion', 'plugins.map.header',
    'plugins.chain.onlyWhen', 'plugins.chain.and', 'plugins.chain.or', 'plugins.chain.otherwise',
    'plugins.viewAs.hintEdit', 'plugins.viewAs.hintPreview',
    'plugins.chain.enters', 'plugins.chain.textKept', 'plugins.chain.elseLine', 'plugins.version.header', 'plugins.version.footer', 'plugins.origin.openOn',
    'plugins.update.conflict', 'plugins.update.lines', 'plugins.update.edited', 'plugins.update.hiveSide',
    'plugins.reviewer.next',
    'plugins.update.version',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'based on {name}', 'preview · {workspace} · read only', 'hive plugin {version}', 'map · generated from the text',
    'only when {condition}', 'and', 'or', 'otherwise',
    'pick a workspace to see the text as it receives it.',
    'resolved variables and conditional blocks that do not apply dimmed: what {workspace} receives.',
    'applies', 'text kept', 'else · line {line}', 'versions of {name}', 'each workspace uses one version. editing here changes only the open version.', 'open on {host}',
    'conflict', 'lines {start}–{end}', 'edited {date}', 'hive {version}',
    'next annotation',
    'version: {name}',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'baseada em {name}', 'preview · {workspace} · só leitura', 'plugin hive {version}', 'mapa · gerado do texto',
    'só quando {condition}', 'e', 'ou', 'senão',
    'escolha um workspace para ver o texto como ele recebe.',
    'variáveis resolvidas e blocos condicionais que não valem esmaecidos. é o que {workspace} recebe.',
    'entra', 'texto mantido', 'else · linha {line}', 'versões de {name}', 'cada workspace usa uma versão. editar aqui muda só a versão aberta.', 'abrir em {host}',
    'conflito', 'linhas {start}–{end}', 'editada em {date}', 'hive {version}',
    'próxima anotação',
    'versão: {name}',
  ]);
});

test('an evaluation\'s card copy reads as the spec writes it, in both languages, and never says rodar (#877)', () => {
  const keys = ['stageEvaluate.reviewing.other', 'stageEvaluate.judging', 'stageEvaluate.rejected', 'stageEvaluate.failed'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['avaliando · {n} revisores', 'julgando', 'avaliação reprovou: {list}', 'avaliação falhou: {reason}']);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['reviewing · {n} reviewers', 'judging', 'evaluation rejected: {list}', 'evaluation failed: {reason}']);
  const ours = Object.entries(MESSAGES.pt).filter(([key]) => key.startsWith('stageEvaluate.'));
  assert.equal(ours.some(([, text]) => /\brod(ar|ando|am)\b/.test(text)), false);
});

test('the evaluate stage\'s Settings copy reads as the spec writes it, in both languages, and never says rodar (#877)', () => {
  const keys = ['settings.stages.action.evaluate', 'settings.stages.evaluate.reviewers', 'settings.stages.evaluate.reviewers.add', 'settings.stages.evaluate.reviewers.hint',
    'settings.stages.evaluate.judge', 'settings.stages.evaluate.threshold', 'settings.stages.evaluate.threshold.hint', 'settings.stages.evaluate.rubric', 'settings.stages.evaluate.rubric.hint', 'flow.verdict.approved', 'flow.verdict.rejected'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['avaliar', 'revisores', '+ revisor', 'executam em paralelo; cada um escreve achados com evidência (arquivo e linha)', 'juiz', 'limiar', 'nota de 0 a 10', 'rubrica',
    'uma dimensão por linha · o juiz lê os achados, dá uma nota a cada dimensão e toda nota precisa chegar ao limiar', 'aprovou', 'reprovou']);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['evaluate', 'reviewers', '+ reviewer', 'they run in parallel; each writes findings with evidence (file and line)', 'judge', 'threshold', 'score from 0 to 10', 'rubric',
    'one dimension per line · the judge reads the findings, scores each dimension, and every score must reach the threshold', 'approved', 'rejected']);
  const ours = Object.entries(MESSAGES.pt).filter(([key]) => key.startsWith('settings.stages.evaluate.'));
  assert.equal(ours.some(([, text]) => /\brod(ar|ando|am)\b/.test(text)), false);
});

test('the clear-session switch\'s copy reads as the spec writes it, in both languages (#494)', () => {
  assert.deepEqual(
    [MESSAGES.en['settings.stages.clearSession'], MESSAGES.en['settings.stages.clearSession.hint'], MESSAGES.en['settings.stages.clearSession.noPrompt']],
    ['clears its session when it ends', "when a task leaves this stage, its session leaves the task's list, as clear does", 'a stage without a prompt starts no session: nothing to clear'],
  );
  assert.deepEqual(
    [MESSAGES.pt['settings.stages.clearSession'], MESSAGES.pt['settings.stages.clearSession.hint'], MESSAGES.pt['settings.stages.clearSession.noPrompt']],
    ['limpa a sessão ao terminar', 'quando a tarefa sai desta etapa, a sessão dela sai da lista da tarefa, como o limpar faz', 'uma etapa sem prompt não inicia sessão: nada a limpar'],
  );
});

test("the benchmark config tab's copy exists in both languages, reads as the screen writes it, and never says rodar (#463)", () => {
  const ours = (language: 'en' | 'pt'): [string, string][] => Object.entries(MESSAGES[language]).filter(([key]) => key.startsWith('benchmark.config.'));
  assert.ok(ours('en').length > 100, `only ${ours('en').length} keys`);
  assert.equal(ours('pt').some(([, text]) => /\brod(ar|ando|am|ou)\b/.test(text)), false);
  const keys = ['benchmark.config.locked', 'benchmark.config.seed.forkNotice', 'benchmark.config.iso.risk', 'benchmark.config.pace.now', 'benchmark.config.eval.rejudge'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'a config trava enquanto o experimento executa', 'salvar cria um experimento novo; as rodadas ficam neste', '{arms} sem pergunta e sem regra de negação',
    'agora {tokens} · {percent}', 'julgar de novo sem executar',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'the config locks while the experiment runs', 'saving creates a new experiment; the rounds stay in this one', '{arms} without prompts and without a deny rule',
    'now {tokens} · {percent}', 'judge again without running',
  ]);
  for (const language of ['en', 'pt'] as const) {
    for (const key of ['benchmark.config.discardTitle', 'benchmark.config.eval.rejudgeTitle'] as const) assert.match(MESSAGES[language][key], /^\p{Lu}[^?]*$/u, `${language}.${key}`);
  }
});

test("the report tab's copy reads as the spec writes it, in both languages, and never says rodar (#467)", () => {
  const keys = ['benchmark.report.empty', 'benchmark.report.evaluateTitle', 'benchmark.report.evaluateConfirm', 'benchmark.report.mixedRubrics', 'benchmark.report.row.restarts'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['nenhum run terminado ainda', 'Avaliar de novo', 'avaliar', '· rubricas diferentes entre runs', 'restarts']);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['no run has finished yet', 'Evaluate again', 'evaluate', '· different rubrics across runs', 'restarts']);
  assert.equal(MESSAGES.pt['benchmark.report.evaluateText.other'], 'os coletores, os cenários de clique e o juiz executam de novo nos {n} runs terminados e o relatório é refeito. leva tempo e gasta tokens.');
  const ours = Object.entries(MESSAGES.pt).filter(([key]) => key.startsWith('benchmark.report.'));
  assert.ok(ours.length > 40, `only ${ours.length} report keys`);
  assert.equal(ours.some(([, text]) => /\brod(ar|ando|am)\b/.test(text)), false);
});

test('the agents\' save errors read in both languages, agent-neutral (#482)', () => {
  assert.equal(MESSAGES.pt['settings.agents.error.stage'], 'a etapa {n} executa o {agent}, que está desabilitado: habilite-o em execução › agentes ou escolha outro agente');
  assert.equal(MESSAGES.en['settings.agents.error.claudeModel'], '"{model}" is not a {agent} model');
});

test('a removal refusal reads as the spec writes it, in both languages, and never says rodar (#660)', () => {
  const keys = ['deleteActivity.refused.dirty', 'deleteActivity.refused.unmerged', 'deleteActivity.refused.unexpected', 'deleteActivity.failed'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['{path} has changes that are not committed:\n{files}', 'the branch {branch} is not merged into {target}', 'Unexpected error', 'Unexpected error']);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['{path} tem mudanças não commitadas:\n{files}', 'o branch {branch} não está mergeado em {target}', 'Erro inesperado', 'Erro inesperado']);
  assert.equal(keys.some((key) => /\brod(ar|ando|am|ou)\b/.test(MESSAGES.pt[key])), false);
  setLanguage('en');
  assert.equal(t('deleteActivity.refused.unmerged', { branch: 'hive/1-x', target: 'HEAD' }), 'the branch hive/1-x is not merged into HEAD');
});

test('the cross-flow copy reads as the spec writes it, in both languages (#691)', () => {
  const keys = ['settings.transitions.to.ownFlow', 'settings.transitions.otherFlow', 'settings.transitions.to.hint.flows', 'settings.transitions.legend.flows', 'settings.transitions.incoming',
    'settings.transitions.outgoing', 'settings.stages.from.arrivals', 'settings.stages.entered', 'settings.flows.entered'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    '{flow} · este fluxo', 'outro fluxo', 'onde a tarefa entra · noutro fluxo, ela muda de fluxo com a worktree, a branch e as sessões · fim tira a tarefa do Hive',
    'pílula com seta = outro fluxo: a tarefa muda de fluxo com a worktree, a branch e as sessões', 'chega de {from}, {when} · edite no fluxo {flow}', '{route} · a tarefa muda de fluxo',
    'chega de {list}', '{transition} entra nesta etapa: mude o destino dela antes de remover', '{transition} entra neste fluxo: mude o destino dela antes de excluir',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    '{flow} · this flow', 'other flow', 'where the task enters · in another flow, it changes flow with the worktree, the branch and the sessions · end takes it out of the Hive',
    'pill with an arrow = another flow: the task changes flow with the worktree, the branch and the sessions', 'arrives from {from}, {when} · edit it in flow {flow}', '{route} · the task changes flow',
    'arrives from {list}', '{transition} enters this stage: change its target before removing it', '{transition} enters this flow: change its target before deleting it',
  ]);
});

test('the create-task entry points\' copy reads as the spec writes it, in both languages (#774)', () => {
  const read = (): string[] => [
    t('search.createTask', { term: 'x' }), t('search.newActivity', { term: 'x' }), t('header.createTask'), t('header.createTask.title'), t('create.fromSource', { source: 'work' }),
  ];
  setLanguage('pt');
  assert.deepEqual(read(), ['+ criar tarefa "x"', '+ nova atividade "x"', '+ criar tarefa', 'criar tarefa nesta source · abre o diálogo criar tarefa', ' · da tabela de work']);
  setLanguage('en');
  assert.deepEqual(read(), ['+ create task "x"', '+ new activity "x"', '+ create task', 'create a task in this source · opens the create-task dialog', ' · from the work table']);
});

test('the Command Semaphores card reads as the screen writes it, in both languages, and the rules section names it in its nav and its header (#803)', () => {
  const read = (): string[] => [
    t('settings.semaphores.title'), t('settings.semaphores.add'), t('settings.semaphores.empty'), t('settings.semaphores.limitOf', { name: 'memory' }),
    t('settings.semaphores.reservationOf', { name: 'memory' }), t('settings.semaphores.remove', { name: 'memory' }), t('settings.section.rules.hint'), t('settings.section.rules.description'),
  ];
  setLanguage('pt');
  assert.deepEqual(read(), [
    'revezamentos', '+ revezamento', 'uma linha sem revezamento executa na hora', 'memory: ao mesmo tempo', 'memory: reserva da vez', 'remover memory',
    'tokens, uso, revezamentos', 'quanto o Hive pode gastar, em tokens, como ele desacelera conforme o uso sobe e quantos comandos pesados executam juntos.',
  ]);
  setLanguage('en');
  assert.deepEqual(read(), [
    'Command Semaphores', '+ semaphore', 'a line with no semaphore runs at once', 'memory: at the same time', 'memory: turn reservation', 'remove memory',
    'tokens, usage, semaphores', 'how much the Hive may spend, in tokens, how it slows down as usage rises and how many heavy commands run together.',
  ]);
});

test('the semaphore picker, its hint and the commands card foot read as the screen writes them, in both languages (#804)', () => {
  const read = (): string[] => [
    t('settings.commands.semaphore.label', { command: 'testes', workspace: 'core-api', semaphore: 'memory' }), t('settings.commands.semaphore.none'),
    t('settings.commands.semaphore.title', { name: 'memory' }), t('settings.commands.semaphore.titleNone'), t('settings.commands.semaphore.note'),
    t('settings.commands.semaphore.empty'), t('settings.commands.semaphore.allLines', { name: 'memory', n: 2 }),
    t('settings.commands.semaphore.someLines', { name: 'memory', workspaces: 'agent-hive' }), t('settings.commands.semaphore.foot'), t('settings.commands.semaphore.footLink'),
  ];
  setLanguage('pt');
  assert.deepEqual(read(), [
    'revezamento de testes em core-api: memory', 'nenhum', 'revezamento: memory', 'sem revezamento', 'a linha espera a vez com as outras do mesmo revezamento',
    'nenhum revezamento ainda · crie um em regras › revezamentos', 'memory nas 2 linhas', 'memory em agent-hive',
    'põe a linha num revezamento, que limita quantas executam juntas no Hive todo:', 'regras › revezamentos',
  ]);
  setLanguage('en');
  assert.deepEqual(read(), [
    "testes's semaphore in core-api: memory", 'none', 'semaphore: memory', 'no semaphore', 'the line waits its turn with the others of the same semaphore',
    'no semaphore yet · create one in rules › Command Semaphores', 'memory on the 2 lines', 'memory in agent-hive',
    'puts the line in a semaphore, which caps how many run together across the whole Hive:', 'rules › Command Semaphores',
  ]);
});

test('the relations section\'s copy (#829): both languages, relação in Portuguese, agent-neutral', () => {
  const keys = ['relations.add', 'relations.type', 'relations.none'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['+ relation', 'relation type', 'no relations']);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['+ relação', 'tipo de relação', 'nenhuma relação']);
});

test('the details panel sections\' copy (#958): both languages', () => {
  const keys = ['detail.section.info', 'blockers.title', 'blockers.note', 'blockers.notBlocked', 'checkpoints.summary.one', 'checkpoints.summary.other', 'detail.totalLabel', 'detail.description'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'about this section', 'relations', 'these are the task\'s dependencies in its source (GitHub, Jira). a blocked task does not start until the blocker closes.', 'not blocked',
    '{n} checkpoint · last {ago} · {stage}', '{n} checkpoints · last {ago} · {stage}', 'worked', 'description',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'sobre esta seção', 'relacionamentos', 'são as dependências da tarefa na source (GitHub, Jira). a tarefa bloqueada não inicia até o bloqueio fechar.', 'não está bloqueada',
    '{n} ponto · último {ago} · {stage}', '{n} pontos · último {ago} · {stage}', 'trabalhou', 'descrição',
  ]);
});

test('the empty stages\' copy (#914): both languages', () => {
  const keys = ['flow.strip.tip', 'flow.strip.label', 'flow.strip.moveTo', 'stage.empty', 'tasks.display.emptyStages', 'tasks.display.emptyStages.open', 'tasks.display.emptyStages.collapse', 'tasks.display.emptyStages.merge', 'tasks.display.emptyStages.hint.open', 'tasks.display.emptyStages.hint.collapse', 'tasks.display.emptyStages.hint.merge'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['{stage} · empty · opens when a task enters', '{stage}, empty, collapsed', 'move to {stage}', 'no tasks',
    'empty stages', 'open', 'collapsed', 'merged', 'they stay open, as wide as the other stages.', 'each empty stage becomes a narrow strip.', 'they collapse, and neighbouring ones become a single strip.']);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['{stage} · vazia · abre quando uma tarefa entrar', '{stage}, vazia, recolhida', 'mover para {stage}', 'nenhuma tarefa',
    'etapas vazias', 'abertas', 'recolhidas', 'juntas', 'ficam abertas, do tamanho das outras etapas.', 'cada etapa vazia vira uma faixa estreita.', 'recolhem, e as vizinhas viram uma faixa só.']);
});

test('a refused account\'s short messages exist for every provider and code in both languages; the agents\' name their agent through {agent}, GitHub\'s name none (#953)', () => {
  for (const language of ['en', 'pt'] as const) {
    for (const provider of ['claude', 'copilot', 'github'] as const) {
      for (const code of ['missing', 'mismatch', 'unreachable'] as const) {
        const text = MESSAGES[language][`start.failed.account_${provider}_${code}` as const];
        assert.equal(text.includes('{agent}'), provider !== 'github', `${language} ${provider} ${code}`);
      }
    }
  }
  assert.deepEqual([MESSAGES.en['start.failed.account_github_missing'], MESSAGES.pt['start.failed.account_github_missing']], [
    'the GitHub login chosen in Settings has no saved token: add it again or choose another',
    'o login do GitHub escolhido na configuração não tem token salvo: adicione de novo ou escolha outro',
  ]);
});

test('the accounts card reads as the handoff writes it, in both languages; the agents\' groups are named from AGENTS, so no key names them (#964)', () => {
  const keys = [
    'settings.accounts', 'settings.accounts.hint', 'settings.accounts.github', 'settings.accounts.copilot.hint', 'settings.accounts.github.hint',
    'settings.accounts.github.connection', 'settings.accounts.machine', 'settings.accounts.loading', 'settings.accounts.failed.github',
    'settings.accounts.failed.claude', 'settings.accounts.retry', 'settings.accounts.gone',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'accounts', 'the account each new run starts on · this machine\'s login is what the agent and gh use when none is chosen', 'github',
    'runs on a GitHub login · the same ones as the github group',
    'the runs\' gh uses this account · git\'s own pushes follow it only through gh\'s credential helper (gh auth setup-git) · the sources are read through the',
    'GitHub connection', 'this machine\'s login', 'reading the stored accounts…', 'couldn\'t read the GitHub accounts right now · the chosen one still applies ·',
    'couldn\'t read the stored accounts right now · the chosen one still applies ·', 'try again', 'no longer stored: runs on it are refused · choose another',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'contas', 'em que conta cada execução nova roda · o login desta máquina é o que o agente e o gh usam sem conta escolhida', 'github',
    'roda num login do GitHub · os mesmos do grupo github',
    'o gh das execuções usa esta conta · os pushes do git só a seguem pelo credential helper do gh (gh auth setup-git) · as fontes são lidas pela',
    'conexão do GitHub', 'login desta máquina', 'lendo as contas guardadas…', 'não deu para ler as contas do GitHub agora · a escolhida continua valendo ·',
    'não deu para ler as contas guardadas agora · a escolhida continua valendo ·', 'tentar de novo', 'não está mais guardada: execuções nela são recusadas · escolha outra',
  ]);
  assert.ok(!('settings.accounts.claude' in MESSAGES.en) && !('settings.accounts.copilot' in MESSAGES.en));
});

test('the accounts card\'s add and remove read as the handoff writes them, in both languages (#965)', () => {
  const keys = [
    'settings.accounts.add.claude', 'settings.accounts.add.github', 'settings.accounts.add.name.label', 'settings.accounts.add.name.hint',
    'settings.accounts.add.submit', 'settings.accounts.add.cancel', 'settings.accounts.add.close', 'settings.accounts.add.refused.name-empty',
    'settings.accounts.add.refused.name-too-long', 'settings.accounts.add.refused.name-taken', 'settings.accounts.add.claude.pending',
    'settings.accounts.add.claude.link', 'settings.accounts.add.github.newLogin', 'settings.accounts.add.github.waiting',
    'settings.accounts.add.github.typeCode', 'settings.accounts.add.github.code', 'settings.accounts.add.github.link',
    'settings.accounts.add.failed.exited', 'settings.accounts.add.failed.ghExited', 'settings.accounts.add.failed.token',
    'settings.accounts.add.failed.timeout', 'settings.accounts.add.failed.store', 'settings.accounts.add.failed.missing', 'settings.accounts.add.done', 'settings.accounts.remove.label',
    'settings.accounts.remove.confirm', 'settings.accounts.remove.confirmHint', 'settings.accounts.remove.locked', 'settings.accounts.remove.inUse',
    'settings.accounts.remove.failed',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    '+ account', '+ login', 'account name', 'a name to tell the account apart · you sign in in the browser next', 'add', 'cancel', 'close',
    'give the account a name', 'name too long: up to {max} characters', 'an account with this name already exists · choose another',
    'finish signing in in the browser', 'open the sign-in page', 'new login', 'waiting for gh…', 'type this code on GitHub', 'one-time code:',
    'open GitHub', 'the sign-in stopped before it finished', 'gh stopped before the sign-in finished', 'GitHub sent no token back',
    'the sign-in took too long and was stopped', 'signed in, but the account couldn\'t be stored', 'the Hive does not find {tool}', '{name} added', 'remove {name}', 'remove?',
    'deletes the stored token', 'chosen for runs · choose and save another before removing it',
    '{name} is in use by runs · choose and save another before removing it', 'couldn\'t remove {name} right now ·',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    '+ conta', '+ login', 'nome da conta', 'um nome para reconhecer a conta · depois você entra no navegador', 'adicionar', 'cancelar', 'fechar',
    'dê um nome à conta', 'nome longo demais: até {max} caracteres', 'já existe uma conta com esse nome · escolha outro',
    'termine o login no navegador', 'abrir a página de login', 'novo login', 'esperando o gh…', 'digite este código no GitHub',
    'código de uso único:', 'abrir o GitHub', 'o login parou antes de terminar', 'o gh parou antes de terminar o login',
    'o GitHub não devolveu um token', 'o login demorou demais e foi cancelado', 'o login deu certo, mas não deu para guardar a conta', 'o Hive não encontra o {tool}',
    '{name} adicionada', 'remover {name}', 'remover?', 'apaga o token guardado', 'escolhida para as execuções · escolha e salve outra antes de remover',
    '{name} está em uso nas execuções: escolha e salve outra antes de remover', 'não deu para remover {name} agora ·',
  ]);
});

test('the accounts card\'s GitLab group reads in both languages: rows only, the expiry as the user chose it (#1048)', () => {
  const keys = ['settings.accounts.gitlab', 'settings.accounts.failed.gitlab', 'settings.accounts.gitlab.expires', 'settings.accounts.gitlab.expired'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['gitlab', 'couldn\'t read the GitLab accounts right now ·', 'expires {date}', 'expired']);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['gitlab', 'não deu para ler as contas do GitLab agora ·', 'expira em {date}', 'expirado']);
});

test('the GitLab connect form and every refusal read in both languages (#1048)', () => {
  const keys = [
    'settings.accounts.add.gitlab', 'settings.accounts.add.gitlab.name', 'settings.accounts.gitlab.host', 'settings.accounts.gitlab.hostHint',
    'settings.accounts.gitlab.token', 'settings.accounts.gitlab.tokenHint', 'settings.accounts.gitlab.tokenLink', 'settings.accounts.gitlab.connect',
    'settings.accounts.gitlab.connecting', 'settings.accounts.gitlab.refused.host', 'settings.accounts.gitlab.refused.token',
    'settings.accounts.gitlab.refused.refused', 'settings.accounts.gitlab.refused.scope', 'settings.accounts.gitlab.refused.unverifiable',
    'settings.accounts.gitlab.refused.unreachable', 'settings.accounts.gitlab.refused.unknown', 'settings.accounts.gitlab.refused.failed',
  ] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    '+ account', '+ account on GitLab', 'host', 'gitlab.com, or a host saved under flow › GitLab hosts', 'personal access token', 'with the api scope',
    'create one on GitLab', 'connect', 'connecting…', 'not a GitLab host · save it under flow › GitLab hosts first', 'paste the whole token, with no spaces',
    'GitLab refused this token · check it and try again', 'the token lacks the api scope · create one with api',
    'this GitLab can\'t show the token\'s scopes: it needs version 15.5 or later', 'couldn\'t reach GitLab right now · try again',
    'this host has no stored account', 'couldn\'t connect the account right now · try again',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    '+ conta', '+ conta no GitLab', 'host', 'gitlab.com, ou um host salvo em fluxo › hosts GitLab', 'token de acesso pessoal', 'com o escopo api',
    'criar um no GitLab', 'conectar', 'conectando…', 'não é um host GitLab · salve-o antes em fluxo › hosts GitLab', 'cole o token inteiro, sem espaços',
    'o GitLab recusou este token · confira e tente de novo', 'o token não tem o escopo api · crie um com api',
    'este GitLab não mostra os escopos do token: precisa da versão 15.5 ou mais nova', 'não deu para falar com o GitLab agora · tente de novo',
    'este host não tem conta guardada', 'não deu para conectar a conta agora · tente de novo',
  ]);
});

test('the PR screens\' copy names the host (#1062): each changed key holds {host} in both languages and names no host itself; the GitHub keys are gone', () => {
  const keys = ['header.host', 'header.host.title', 'pr.changed', 'pr.notListed', 'pr.review.own', 'pr.error.notFound', 'pr.error.host', 'pr.other.createBody', 'pr.other.note', 'repos.menu.open'] as const;
  for (const language of ['en', 'pt'] as const) {
    for (const key of keys) {
      assert.match(MESSAGES[language][key], /\{host\}/, `${language}.${key}`);
      assert.doesNotMatch(MESSAGES[language][key], /GitHub|GitLab/, `${language}.${key}`);
    }
  }
  for (const gone of ['header.github', 'header.github.title', 'pr.error.github']) assert.equal(Object.hasOwn(MESSAGES.en, gone), false, gone);
  setLanguage('en');
  assert.equal(t('pr.error.notFound', { host: 'GitLab' }), 'This PR was not found on GitLab.');
  assert.equal(t('header.host.title', { host: 'GitLab' }), 'open on GitLab');
  setLanguage('pt');
  assert.equal(t('header.host.title', { host: 'GitLab' }), 'abrir no GitLab');
  assert.equal(t('pr.review.own', { host: 'GitLab' }), 'o GitLab não deixa aprovar o próprio PR');
  setLanguage('en');
});

test('the benchmark cancel copy (#1122): the ⋯ item, its confirm, the chip and the sidebar word, in both languages', () => {
  const keys = ['benchmark.header.cancel', 'benchmark.header.cancelTitle', 'benchmark.header.cancelText', 'benchmark.header.chip.cancelled', 'benchmark.sidebar.cancelled'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'cancel experiment',
    'Cancel experiment',
    'its live runs stop and it never runs again. The rounds that ended keep their results and stay in the report.',
    'cancelled · round {n}/{m}',
    'cancelled',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'cancelar experimento',
    'Cancelar experimento',
    'as runs vivas param e ele nunca mais roda. As rodadas que terminaram mantêm seus resultados e continuam no relatório.',
    'cancelado · rodada {n}/{m}',
    'cancelado',
  ]);
});

test('the tier fields keep cheap and strong as is; the accessible name starts with the visible label (#1129, #1139)', () => {
  setLanguage('pt');
  assert.equal(t('settings.agents.tier.label', { tier: 'cheap' }), 'subagente cheap');
  assert.equal(t('settings.agents.tier.of', { agent: 'codex', tier: 'cheap' }), 'subagente cheap do codex');
  assert.equal(t('settings.agents.tier.session'), 'modelo da sessão');
  setLanguage('en');
  assert.equal(t('settings.agents.tier.label', { tier: 'strong' }), 'strong subagent');
  assert.equal(t('settings.agents.tier.of', { agent: 'codex', tier: 'strong' }), 'strong subagent of codex');
  assert.equal('settings.agents.tier.hint' in MESSAGES.en || 'settings.agents.tier.hint' in MESSAGES.pt, false);
  assert.equal(t('settings.agents.tier.session'), "session's model");
});

test('the needs-you dots\' tooltips (#1128): one per status, in both languages', () => {
  const keys = ['tasks.needsYou.waiting', 'tasks.needsYou.approval'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['{n} awaiting you', '{n} in review']);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['{n} aguardando você', '{n} em review']);
  assert.equal(Object.hasOwn(MESSAGES.en, 'flow.node.waiting') || Object.hasOwn(MESSAGES.pt, 'flow.node.waiting'), false, 'the node reads tasks.needsYou now');
});

test('the copy of the conditions line, your turn and the approve reason is gone, in both languages (#1268)', () => {
  for (const key of ['wait.foot.yourTurn', 'wait.foot.waiting', 'wait.foot.title', 'wait.conditions', 'wait.state.passed', 'wait.state.approval', 'tasks.needsYou.review', 'approval.stillToPass', 'stageCi.waiting', 'stageCi.waitingPr', 'running.ci', 'status.review']) {
    assert.equal(key in MESSAGES.en || key in MESSAGES.pt, false, key);
  }
});

test('the benchmark run card names the usage rule holding its run (#1151), in both languages', () => {
  assert.equal(MESSAGES.en['benchmark.execution.card.held'], 'held by a usage rule: {rule}');
  assert.equal(MESSAGES.pt['benchmark.execution.card.held'], 'retida por uma regra de uso: {rule}');
});

test('add a workspace first reads in both languages (#657)', () => {
  setLanguage('en');
  assert.equal(t('workspace.addFirst'), 'add a workspace first');
  setLanguage('pt');
  assert.equal(t('workspace.addFirst'), 'adicione um workspace primeiro');
  assert.equal(t('tour.step', { n: 1, total: 7 }), '1 de 7');
  setLanguage('en');
  assert.equal(t('tour.step', { n: 1, total: 7 }), '1 of 7');
});

test('the flow chart\'s legends say when an arrow with one exit and with several is dashed, in both languages (#1188)', () => {
  const keys = ['settings.transitions.legend', 'benchmark.arms.settings.flowNote'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), [
    'click a stage or an arrow to edit · dashed = automatic going back to an earlier stage, with tries · solid = yours, no limit, or any other automatic one · the arrow on top goes back to its own stage · an arrow with several exits lists them all on its pill, each with its own tries: solid when one of them is yours, dashed when all are automatic',
    'click a stage to edit it · dashed = automatic going back, with tries, or several exits, all automatic · label = verdict',
  ]);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), [
    'clique numa etapa ou numa seta para editar · tracejado = automática que volta a uma etapa anterior, com tentativas · contínua = sua, sem limite, ou outra automática · a seta por cima volta para a própria etapa · uma seta com várias saídas lista todas na pílula, cada uma com as suas tentativas: contínua quando uma delas é sua, tracejada quando todas são automáticas',
    'clique numa etapa para editá-la · tracejado = automática que volta, com tentativas, ou várias saídas, todas automáticas · etiqueta = veredito',
  ]);
});

test('the external wait\'s and the open PR\'s copy reads as the spec writes it, in both languages (#1268)', () => {
  const keys = ['wait.foot.one', 'wait.foot.many', 'task.prOpen', 'start.stopsForApproval'] as const;
  assert.deepEqual(keys.map((key) => MESSAGES.en[key]), ['waiting for {name}', 'waiting: {list}', 'PR open', '{stage} · awaits your approval']);
  assert.deepEqual(keys.map((key) => MESSAGES.pt[key]), ['aguardando {name}', 'aguardando: {list}', 'PR aberto', '{stage} · aguarda sua aprovação']);
});

test('the monitor\'s run copy reads as the spec writes it, in both languages (#973)', () => {
  const copy: Record<string, [string, string]> = {
    'monitor.run.menu': ['run', 'executar'],
    'monitor.run.inWorktree': ['in {activity}\'s worktree', 'na worktree de {activity}'],
    'monitor.run.inCheckout': ['in {workspace}\'s checkout', 'no checkout de {workspace}'],
    'monitor.run.other': ['other command…', 'outro comando…'],
    'monitor.run.another': ['run another…', 'executar outro…'],
    'monitor.run.title': ['run {where}', 'executar {where}'],
    'monitor.run.field': ['command', 'comando'],
    'monitor.run.placeholder': ['name or command line', 'nome ou linha de comando'],
    'monitor.run.commands': ['workspace commands', 'comandos do workspace'],
    'monitor.run.recents': ['recent', 'recentes'],
    'monitor.run.enterHint': ['↵ runs · the output goes to the console', '↵ executa · a saída vai para o console'],
    'monitor.run.escHint': ['esc closes', 'esc fecha'],
    'monitor.run.noWorktree': ['this activity has no worktree ready to run in', 'esta atividade não tem uma worktree pronta para executar'],
    'monitor.run.many': ['{n} commands · {time}', '{n} comandos · {time}'],
    'monitor.run.failed': ['{name} · failed · exit {code}', '{name} · falhou · exit {code}'],
    'monitor.run.cancel': ['cancel', 'cancelar'],
    'monitor.run.cancelName': ['cancel {name}', 'cancelar {name}'],
    'monitor.run.seeConsole': ['see in console', 'ver no console'],
  };
  const listed = (messages: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(messages).filter(([key]) => key.startsWith('monitor.run.')));
  assert.deepEqual(listed(MESSAGES.en), Object.fromEntries(Object.entries(copy).map(([key, [en]]) => [key, en])));
  assert.deepEqual(listed(MESSAGES.pt), Object.fromEntries(Object.entries(copy).map(([key, [, pt]]) => [key, pt])));
});

test('the copy of the sidebar\'s máquina and daemon reads as the spec writes it, in both languages (#984)', () => {
  const copy: Record<string, [string, string]> = {
    'monitor.machine.title': ['machine', 'máquina'],
    'monitor.machine.cores': ['{n} cores', '{n} núcleos'],
    'monitor.machine.high': ['high pressure', 'pressão alta'],
    'monitor.machine.normal': ['normal', 'normal'],
    'monitor.machine.alert': ['memory pressure is high', 'memória em pressão alta'],
    'monitor.machine.swapRising': ['swap rising', 'swap subindo'],
    'monitor.machine.idle.one': ['is not running and holds {size}.', 'não está executando e segura {size}.'],
    'monitor.machine.idle.other': ['are not running and hold {size}.', 'não estão executando e seguram {size}.'],
    'monitor.machine.cpu': ['cpu', 'cpu'],
    'monitor.machine.average': ['{n} min average {percent}%', 'média de {n} min {percent}%'],
    'monitor.machine.memory': ['memory', 'memória'],
    'monitor.machine.hive': ['Hive', 'Hive'],
    'monitor.machine.rest': ['rest of the machine', 'resto da máquina'],
    'monitor.machine.steady': ['steady', 'estável'],
    'monitor.machine.rising': ['rising', 'subindo'],
    'monitor.machine.grew': ['+{size} in {n} min', '+{size} em {n} min'],
    'monitor.machine.swap': ['swap', 'swap'],
    'monitor.machine.disk': ['disk', 'disco'],
    'monitor.machine.free': ['{size} free', '{size} livres'],
    'monitor.machine.worktrees': ['worktrees {size}', 'worktrees {size}'],
    'monitor.machine.worktreesPartial': ['not counted: {names}', 'fora da conta: {names}'],
    'monitor.machine.wsl': ['WSL', 'WSL'],
    'monitor.machine.chart.cpu': ['cpu over the last 30 minutes', 'cpu nos últimos 30 minutos'],
    'monitor.machine.chart.memory': ['memory over the last 30 minutes', 'memória nos últimos 30 minutos'],
    'monitor.machine.local': ['local · {workspace}', 'local · {workspace}'],
    'monitor.daemon.title': ['daemon', 'daemon'],
    'monitor.daemon.pid': ['pid', 'pid'],
    'monitor.daemon.eventLoop': ['event loop', 'event loop'],
    'monitor.daemon.ms': ['{n} ms', '{n} ms'],
    'monitor.daemon.p99': ['p99 {n} ms', 'p99 {n} ms'],
    'monitor.daemon.rss': ['rss', 'rss'],
    'monitor.daemon.up': ['up {time}', 'ligado há {time}'],
    'monitor.daemon.sync': ['sync', 'sync'],
    'monitor.daemon.seconds': ['{n} s ago', 'há {n} s'],
    'monitor.daemon.late': ['late', 'atrasado'],
    'monitor.daemon.syncLate': ['sync late', 'sync atrasado'],
    'monitor.daemon.type.github': ['github', 'github'],
    'monitor.daemon.type.jira': ['jira', 'jira'],
    'monitor.daemon.type.clickup': ['clickup', 'clickup'],
    'monitor.daemon.type.local': ['local', 'local'],
  };
  const listed = (messages: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(messages).filter(([key]) => /^monitor\.(?:machine|daemon)\./.test(key)));
  assert.deepEqual(listed(MESSAGES.en), Object.fromEntries(Object.entries(copy).map(([key, [en]]) => [key, en])));
  assert.deepEqual(listed(MESSAGES.pt), Object.fromEntries(Object.entries(copy).map(([key, [, pt]]) => [key, pt])));
});
