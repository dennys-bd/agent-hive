import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COMMON_FIELDS, CORRELATION_FIELDS, TELEMETRY_FIELDS } from '../src/telemetry-events.js';

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const ticked = (text = ''): string[] => [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? '');
const POLICIES = ['PRIVACY.md', 'PRIVACY.pt-BR.md'];
const ENVELOPE = ['distinct_id', 'uuid', 'timestamp']; // the event's own keys, beside its properties

test('both privacy policies list exactly the events and fields the Hive may send (#761)', () => {
  for (const path of POLICIES) {
    const rows = read(path).split('\n').filter((line) => line.startsWith('| `')).map((line) => line.split('|').slice(1, -1));
    const events = rows.filter((cells) => cells.length === 3).map(([event, fields]) => [ticked(event)[0], ticked(fields)]);
    assert.deepEqual(Object.fromEntries(events), TELEMETRY_FIELDS, path);
    assert.deepEqual(rows.filter((cells) => cells.length === 2).flatMap(([fields]) => ticked(fields)).sort(), [...ENVELOPE, ...COMMON_FIELDS].sort(), path);
    for (const field of CORRELATION_FIELDS) assert.ok(read(path).includes(`\`${field}\``), `${path}: ${field}`);
  }
});

test('both policies name the contact, the two switches and the command, and link each other (#761)', () => {
  for (const [path, other] of [POLICIES, [...POLICIES].reverse()] as [string, string][]) {
    for (const text of ['hive_privacy@proton.me', 'DO_NOT_TRACK=1', 'AGENT_HIVE_TELEMETRY_DISABLED=1', 'hive telemetry show', 'PostHog', `](${other})`]) assert.ok(read(path).includes(text), `${path}: ${text}`);
  }
});
