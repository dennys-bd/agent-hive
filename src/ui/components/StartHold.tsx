import { Fragment, type ReactNode, useContext } from 'react';
import { canSetWorkspace, sourceOf } from '../../tasks';
import type { StartHold, State, Task } from '../../types';
import { act } from '@/components/actions';
import { shownBlockerId } from '@/components/BlockerAddRow';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { t } from '@/i18n';
import { type HoldScope, holdText, placeText } from '@/lib/hold-text';
import { PicksContext } from '@/lib/picks';

interface LinesProps { task: Task; state: State; onOpenTask?(itemId: string): void }

// Only the user can lift these two: the task never starts by itself while one holds
const NEEDS_USER: readonly StartHold['kind'][] = ['autoOff', 'noWorkspace'];

/** The status box's word for a task the automation starts next or does not start (#1394); undefined for any other, whose state says it. */
export function useStartWord(task: Task): string | undefined {
  const { places, holds } = useContext(PicksContext).picks;
  if (places[task.item.itemId] !== undefined) return t('pick.next');
  const found = holds[task.item.itemId];
  if (found === undefined) return undefined;
  return t(found.some((hold) => NEEDS_USER.includes(hold.kind)) ? 'hold.alone' : 'hold.yet');
}

// The open blockers, the inherited ones (#424) after the task's own. One in the list opens its details; the source's others are text
function Blockers({ task, state, onOpenTask }: LinesProps) {
  const { blockedBy = [], inheritedBlockedBy = [], blockers } = task.item;
  const refs: { id: string; via?: string }[] = [...blockedBy.map((id) => ({ id })), ...inheritedBlockedBy];
  return refs.map(({ id, via }, i) => {
    const target = state.tasks.find((other) => sourceOf(other) === sourceOf(task) && other.item.id === id);
    const title = blockers?.blockedBy.find((ref) => ref.id === id)?.title ?? target?.item.title;
    const name = via === undefined ? shownBlockerId(id) : t('task.blockedVia', { id: shownBlockerId(id), via: shownBlockerId(via) });
    return (
      <Fragment key={`${id}:${via ?? ''}`}>
        {i === 0 ? ' ' : ', '}
        {target !== undefined && onOpenTask !== undefined
          ? <Button type="button" variant="link" size="xs" className="inline h-auto p-0 font-normal text-review" onClick={() => onOpenTask(target.item.itemId)}>{name}</Button>
          : name}
        {title !== undefined && ` ${title}`}
      </Fragment>
    );
  });
}

function HoldText({ hold, scope, onOpenTask }: { hold: StartHold; scope: HoldScope; onOpenTask?(itemId: string): void }): ReactNode {
  if (hold.kind !== 'blocked') return holdText(hold, scope);
  return <>{t('hold.blocked')}<Blockers task={scope.task} state={scope.state} onOpenTask={onOpenTask} /></>;
}

// What the user can do about it from here: auto on, and a workspace through the route "change workspace" posts to
function HoldActions({ task, state, holds }: { task: Task; state: State; holds: StartHold[] }) {
  const path = `/tasks/${encodeURIComponent(task.item.itemId)}`;
  const has = (kind: StartHold['kind']): boolean => holds.some((hold) => hold.kind === kind);
  if (!NEEDS_USER.some(has)) return null;
  const isLocked = !canSetWorkspace(task, state); // the route refuses it then, as the card's menu says
  return (
    <div className="flex items-center gap-1.5">
      {has('autoOff') && <Button type="button" size="xs" variant="outline" onClick={() => void act(`${path}/auto`, { auto: true })}>{t('hold.turnOn')}</Button>}
      {has('noWorkspace') && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button type="button" size="xs" variant="outline" disabled={isLocked || state.workspaces.length === 0}>{t('hold.chooseWorkspace')}</Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {state.workspaces.map((workspace) => <DropdownMenuItem key={workspace} onSelect={() => void act(`${path}/workspace`, { workspace })}>{workspace}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {has('noWorkspace') && isLocked && <span className="text-muted-foreground text-xs">{t('task.changeWorkspace.locked')}</span>}
    </div>
  );
}

/** The status box's lines for a task the automation starts next or does not start (#1394): when it starts, or what holds it, the first hold as
 * a sentence and the rest after "and also", with a button for each one the user lifts from here. */
export function StartHoldLines({ task, state, onOpenTask }: LinesProps) {
  const { picks, limits } = useContext(PicksContext);
  const place = picks.places[task.item.itemId];
  if (place !== undefined) return <p className="text-xs">{`${placeText(place, state, limits)}.`}</p>;
  const holds = picks.holds[task.item.itemId];
  if (holds === undefined) return null;
  const scope: HoldScope = { task, state, limits, now: Date.now() };
  const say = (hold: StartHold): ReactNode => <HoldText hold={hold} scope={scope} onOpenTask={onOpenTask} />;
  const [first, ...rest] = holds;
  return (
    <>
      <p className="text-xs">{say(first)}.</p>
      {rest.length === 1 && <p className="text-muted-foreground text-xs">{t('hold.also')} {say(rest[0])}.</p>}
      {rest.length > 1 && (
        <div className="flex flex-col gap-1 text-muted-foreground text-xs">
          <p>{t('hold.also')}</p>
          <ul className="flex flex-col gap-1">{rest.map((hold) => <li key={hold.kind}>{say(hold)}</li>)}</ul>
        </div>
      )}
      <HoldActions task={task} state={state} holds={holds} />
    </>
  );
}
