// What never leaves this machine (#761), one sample of each kind: telemetry and the problem report are both checked against it
import { randomBytes } from 'node:crypto';

export interface NeverLeaves { repository: string; branch: string; path: string; title: string; token: string }

/** The token is built at runtime: no token shape is ever a literal in a fixture. */
export const neverLeaves = (): NeverLeaves => ({
  repository: 'secret-owner/secret-repository', branch: 'hive/secret-branch', path: '/home/ana/secret-folder/secret.ts', title: 'the secret title',
  token: `ghp_${randomBytes(18).toString('hex')}`,
});
