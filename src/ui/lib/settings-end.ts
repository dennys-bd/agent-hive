import { END_DEFAULTS, type FlowEnd } from '../../types.js';
import { byRow, named, type StageRow } from './settings-stages.js';

// comb.end in the Settings form (#1393): the draft keys its sources by row id, as a transition's are, so a rename carries them

export const endDraft = (end: FlowEnd = END_DEFAULTS, rows: readonly StageRow[]): FlowEnd => ({ sources: byRow(end.sources, rows), deleteActivity: end.deleteActivity });

export const endFrom = (draft: FlowEnd, rows: readonly StageRow[]): FlowEnd => ({ sources: named(draft.sources, rows), deleteActivity: draft.deleteActivity });
