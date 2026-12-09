// A subagent's model tier (#1131): the `tier:` key of its frontmatter, resolved per agent through Config.agentTiers by the plugin render.
// Node-free, as src/template.ts is: the UI's lint and preview read the same parse. Out of template.ts, which is near 400 lines.
import { type Tier, TIERS } from './types.js';

export interface TemplateTier {
  value: Tier;
  line: number; // the key's file line
}

/** The lint's and the render's refusal of a skill's tier: a skill stage starts as a slash command, where a model would override the stage's. */
export const TIER_ONLY_FOR_SUBAGENTS = 'tier is only for subagents';

export const isTier = (value: unknown): value is Tier => (TIERS as readonly unknown[]).includes(value);

/** Whether the header names a tier, any value: such a file is delivered, never copied, so the key never reaches a CLI. */
export const hasTier = (header: Record<string, unknown>): boolean => Object.hasOwn(header, 'tier');

/** The header's tier at `line`; with a value outside TIERS (a non-string included) an error at that line; undefined with no key. */
export function readTier(header: Record<string, unknown>, line: number): TemplateTier | { line: number; message: string } | undefined {
  if (!hasTier(header)) return undefined;
  return isTier(header.tier) ? { value: header.tier, line } : { line, message: `tier must be one of ${TIERS.join(', ')}` };
}

/** What the plugins view's tier picker reads (#1132): a parse or the original's, ParsedTemplate fits. */
interface TierSource { tier?: TemplateTier; header: Record<string, unknown> }

/** The picker's value, the original's tier beside it, and a hand-written model the file names with no tier: Claude runs on that one. */
export interface TierChoice { value: Tier; original?: Tier; handModel?: string }

export function tierChoice(parsed: TierSource, original?: TierSource): TierChoice {
  const model = parsed.header.model;
  return {
    value: parsed.tier?.value ?? 'default',
    ...(original?.tier === undefined ? {} : { original: original.tier.value }),
    ...(!hasTier(parsed.header) && typeof model === 'string' ? { handModel: model } : {}),
  };
}
