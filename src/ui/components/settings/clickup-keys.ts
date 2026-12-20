import type { MessageKey } from '@/i18n';
import type { ClickupConnectError, ClickupTeamStatus } from '../../../types';

// Each entry is a MessageKey, so tsc refuses a missing code or a missing key (#1243)
export const CLICKUP_REFUSAL_KEY: Record<ClickupConnectError, MessageKey> = {
  refused: 'settings.connections.clickup.error.refused',
  'no-team': 'settings.connections.clickup.error.no-team',
  unreachable: 'settings.connections.clickup.error.unreachable',
};

/** A refused reconnect says the old login stays (the server keeps it). */
export const CLICKUP_REFUSAL_RECONNECT_KEY: Record<ClickupConnectError, MessageKey> = {
  refused: 'settings.connections.clickup.error.refusedReconnect',
  'no-team': 'settings.connections.clickup.error.no-teamReconnect',
  unreachable: 'settings.connections.clickup.error.unreachableReconnect',
};

export const CLICKUP_STATE_KEY: Record<ClickupTeamStatus['state'], MessageKey> = {
  connected: 'settings.connections.clickup.connected',
  refused: 'settings.connections.clickup.refused',
  'no-access': 'settings.connections.clickup.noAccess',
  unreachable: 'settings.connections.clickup.unreachable',
};

export const CLICKUP_KEYS = {
  token: 'settings.connections.clickup.token', connect: 'settings.connections.clickup.connect', cancel: 'settings.cancel',
  reconnect: 'settings.auth.reconnect', disconnect: 'settings.connections.clickup.disconnect',
} satisfies Record<string, MessageKey>;
