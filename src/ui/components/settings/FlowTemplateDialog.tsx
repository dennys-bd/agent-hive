// "+ flow" in Settings › flows (#368, docs/agent/design/settings.hv.html): the template dialog with where the template goes, a new flow or the
// place of one flow's stages. A replace that takes out stages with tasks asks where each stage's go. It changes the draft only; the page saves.
import { useState } from 'react';
import type { Flow } from '../../../types';
import { MoveTasks } from '@/components/flow-template/MoveTasks';
import { TemplateDialog } from '@/components/flow-template/TemplateDialog';
import { TemplateTarget } from '@/components/settings/TemplateTarget';
import { Button } from '@/components/ui/button';
import { type FlowTemplateInput, useFlowTemplate } from '@/hooks/use-flow-template';
import { t } from '@/i18n';
import { routeName } from '@/lib/settings-transitions';

const deletesIn = (flow: Flow): { stage: string; after: string } | undefined => {
  const stage = flow.stages.find((s) => s.action === 'deleteActivity');
  return stage === undefined ? undefined : { stage: stage.name, after: stage.after ?? '' };
};

export function FlowTemplateDialog({ onClose, ...input }: FlowTemplateInput & { onClose(): void }) {
  const { draft, savedFlow, tasks } = input;
  const it = useFlowTemplate(input);
  const [wantsMove, setMoving] = useState(false);
  const { flowId, entering, replacement } = it;
  const moving = wantsMove ? replacement : undefined;
  const asks = replacement !== undefined && replacement.leaving.length > 0 && moving === undefined;
  const label = replacement === undefined ? t('template.add') : t(asks ? 'template.continue' : 'template.replace');
  return (
    <TemplateDialog
      title={t(moving ? 'template.move.title' : 'template.title')} hasClose onDismiss={onClose}
      pick={it.pick} hasBlank onPick={it.setPick} options={it.options} taken={it.taken} problems={it.problems} rows={it.rows}
      onSwitches={it.choices.setSwitches} onSource={(rowId, source) => it.choices.setSource(it.pick, rowId, source)}
      note={moving && t('template.move.onSave')}
      target={(
        <TemplateTarget
          target={it.target} canReplace={it.pick !== 'blank'} name={it.name} nameError={it.nameError} renamed={it.renamed}
          flows={draft.flows} flowId={flowId} taskCount={tasks.filter((task) => savedFlow(flowId)?.stages.some((s) => s.name === task.stage)).length}
          refusal={entering && t('template.target.entered', { route: routeName(entering, draft.stages, draft.flows, flowId) })}
          onTarget={it.setTarget} onName={it.setTyped} onFlow={it.setFlow}
        />
      )}
      step={moving && (
        <MoveTasks
          flow={draft.flows.find((f) => f.id === flowId)?.name.trim() || t('settings.flows.unnamed')} leaving={moving.leaving} kept={moving.kept} stages={moving.stages}
          destinationOf={it.destinationOf} deletes={deletesIn(moving.flow)} onMove={it.move}
        />
      )}
      footer={(
        <>
          {moving && <Button type="button" variant="ghost" size="sm" onClick={() => setMoving(false)}>{t('template.back')}</Button>}
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{t('template.cancel')}</Button>
          <Button type="button" size="sm" disabled={it.isHeld} onClick={asks ? () => setMoving(true) : it.apply}>{label}</Button>
        </>
      )}
    />
  );
}
