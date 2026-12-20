import { useContext, useRef, useState } from 'react';
import { toast } from '@/lib/toast';
import { DESIGN_AGENT, isNewSession, type ReviewFile } from '../../types';
import { DefaultAgentContext } from '@/components/NewRunButton';
import { submitReview } from '@/components/review-actions';
import { sessionName } from '@/components/review-context';
import { useLaunchOptions } from '@/hooks/use-launch-options';
import { useReview } from '@/hooks/use-review';
import { t } from '@/i18n';
import { type Activity, activityKey, activityTitle, reviewKeyOf } from '@/lib/activities';
import { type DesignComment, fileComments, type Recipient, recipientOf } from '@/lib/design-comments';
import type { ReviewKey } from '@/lib/review-events';
import { EMPTY_REVIEW, type ReviewSession, reviewSessions } from '@/lib/review-view';
import { useFocusedSession } from '@/lib/session-focus';

/** What a design pane knows of its file's comments (#113): a task's, or a local activity's (#345). label: what the sessions line names the
 *  activity by, as its tabs do. */
export interface DesignCommentsModel {
  reviewKey: ReviewKey; label: string; activity: Activity; review: ReviewFile; sessions: ReviewSession[];
  open: DesignComment[]; resolved: DesignComment[];
  drafts: number; isBusy: boolean; sendAll(): void;
  /** The one request in flight (#113): undefined at once while another runs; else its answer, the file read again after */
  run(start: () => Promise<unknown>): Promise<unknown>;
  recipient: Recipient; pick(session: string): void; refresh(): void;
  hasDesigner: boolean; // #1266: a session opened here can be DESIGN_AGENT
  /** A send to `to` answered (#1266): a new session the user picked becomes the one it opened, so the next send does not open another. */
  landed(to: string, reached: readonly string[] | undefined): void;
}

// The sessions a comment may go to: a task's records' (#113); a local activity's record's, each with the status of the run holding it now,
// since the server takes only those as a local review's recipients (#344)
const sessionsOf = (activity: Activity): ReviewSession[] =>
  reviewSessions(activity.kind === 'task' ? activity : { records: [activity.record], sessions: activity.kept });

// Whether a new session of the activity can be the designer (#1266): the agent it would run lists it in the activity's workspace. False while
// the list loads and when it fails, so the line never promises an agent that may not exist
function useHasDesigner(activity: Activity): boolean {
  const agent = useContext(DefaultAgentContext);
  const options = useLaunchOptions(activity.kind === 'local' ? activity.workspace : activity.activity.workspace);
  return options?.[agent]?.specializedAgents.some((a) => a.name === DESIGN_AGENT) ?? false;
}

/** A design file's comments in the activity's review (#113, #345), read as the diff pane reads it (#591): on mount, on each review event,
 *  after each action. The recipient is the user's pick for the mounted pane, else recipientOf's default (#1266). */
export function useDesignComments(activity: Activity, path: string): DesignCommentsModel {
  const reviewKey = reviewKeyOf(activity);
  const { review = EMPTY_REVIEW, refresh } = useReview(reviewKey);
  const sessions = sessionsOf(activity);
  const focused = useFocusedSession(activityKey(activity));
  const [picked, setPicked] = useState<string>();
  const hasDesigner = useHasDesigner(activity);
  const recipient = recipientOf({ focused, picked, hasDesigner, sessions });
  const comments = fileComments(review, path);
  const drafts = comments.open.filter((c) => c.kind === 'draft').length;
  const [isBusy, setBusy] = useState(false);
  const inFlight = useRef(false); // the state lags a render behind two clicks in one tick
  // One request of the panel at a time (#113), item actions and the send alike, so a draft is never sent twice
  const run = async (start: () => Promise<unknown>): Promise<unknown> => {
    if (inFlight.current) return undefined;
    inFlight.current = true;
    setBusy(true);
    try {
      return await start();
    } finally {
      inFlight.current = false;
      setBusy(false);
      refresh();
    }
  };
  // Read against the pick at that moment: one the user changed while the send ran stays, and a default is no pick, so it never becomes one
  // The answer may come before the state that lists the new session: recipientOf reads the default until it is listed, then the pick
  const landed = (to: string, reached: readonly string[] | undefined): void => {
    const opened = reached?.[0];
    if (isNewSession(to) && opened !== undefined) setPicked((current) => (current === to ? opened : current));
  };
  // ⌘⇧↵ and the footer (#113): this file's drafts, all to the recipient, in one message. A session that failed, or got the batch unsaved, is
  // named in a toast and its drafts stay. ponytail: the diff pane holds an unsaved session out of the next submit; here a resend pastes that
  // batch again, hold it the same way if it bites
  const sendAll = (): void => {
    if (drafts === 0) return;
    const to = recipient.session;
    void run(() => submitReview(reviewKey, [], { kind: 'design', path, to }).then((answer) => {
      for (const s of answer?.failed ?? []) toast.error(t('review.notDeliveredTo', { session: sessionName(s, sessions) }));
      for (const s of answer?.unsaved ?? []) toast.error(t('review.notSavedTo', { session: sessionName(s, sessions) }));
      landed(to, answer?.reached);
    }));
  };
  return { reviewKey, label: activityTitle(activity), activity, review, sessions, ...comments, drafts, recipient, hasDesigner, pick: setPicked, landed, isBusy, sendAll, run, refresh };
}
