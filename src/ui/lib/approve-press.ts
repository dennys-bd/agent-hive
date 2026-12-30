// The approvals whose press this window has sent and not had answered (#1352): an approval takes one press, from whichever door it comes.
import { useSyncExternalStore } from 'react';

let sent: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
function put(next: ReadonlySet<string>): void {
  sent = next;
  for (const listener of listeners) listener();
}

export const isPressed = (activityId: string): boolean => sent.has(activityId);
/** Whether the activity's approval is being pressed, for the buttons that send it. */
export const usePressed = (activityId: string | undefined): boolean => useSyncExternalStore(subscribe, () => activityId !== undefined && sent.has(activityId));

/** Sends a press unless one of the same approval is still unanswered. Recorded before the request, so a second press in the same tick sends
 * nothing; forgotten once it is answered, refused or failed. */
export async function pressOnce(activityId: string, send: () => Promise<void>): Promise<void> {
  if (isPressed(activityId)) return;
  put(new Set([...sent, activityId]));
  try {
    await send();
  } finally {
    put(new Set([...sent].filter((id) => id !== activityId)));
  }
}

/** Tests only: nothing pressed. */
export function resetApprovePresses(): void {
  put(new Set());
}
