import { canRunCommand } from '../../../task-runs';
import { t } from '@/i18n';
import type { Activity } from '@/lib/activities';
import { taskRef } from '@/lib/operations-activity';

/** Whether a command may start in a panel's activity (#973): the route's own rule for a task; a workspace's checkout is always there. */
export const canRunIn = (activity: Activity): boolean => activity.kind === 'local' || canRunCommand(activity.task, activity.activity);

/** Where it runs, as executar, the picker and the running commands say it. */
export const whereOf = (activity: Activity): string => (activity.kind === 'local'
  ? t('monitor.run.inCheckout', { workspace: activity.workspace })
  : t('monitor.run.inWorktree', { activity: taskRef(activity.task) }));
