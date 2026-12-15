import { Fragment, type ReactNode } from 'react';
import type { State, Task } from '../../types';
import { stageMoves } from '@/components/actions';
import type { MenuKit } from '@/components/menu-kit';

/** The stages a task may move to (#1176), for the task menu's mover para › and the exhausted block's mover para…: its own flow's stages loose on
 * top, then one submenu per other flow, named after it; `leave` (tirar do fluxo) last, only where the caller passes it. A separator stands
 * only between groups that both hold something, so one flow gets no flow submenu and no separator for it. Automatic stages are listed too. */
export function MoveItems({ task, state, kit, leave }: { task: Task; state: Pick<State, 'flows'>; kit: MenuKit; leave?: ReactNode }) {
  const { Item, Separator, Sub, SubTrigger, SubContent } = kit;
  const { own, others } = stageMoves(task, state);
  const groups: [string, ReactNode][] = [];
  if (own.length > 0) groups.push(['own', own.map(({ stage, move }) => <Item key={stage} onSelect={move}>{stage}</Item>)]);
  if (others.length > 0) {
    groups.push(['flows', others.map(({ flow, moves }) => (
      <Sub key={flow}>
        <SubTrigger>{flow}</SubTrigger>
        <SubContent>{moves.map(({ stage, move }) => <Item key={stage} onSelect={move}>{stage}</Item>)}</SubContent>
      </Sub>
    ))]);
  }
  if (leave) groups.push(['leave', leave]);
  return groups.map(([key, group], i) => <Fragment key={key}>{i > 0 && <Separator />}{group}</Fragment>);
}
