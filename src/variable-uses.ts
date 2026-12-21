// Who reads each variable (#1262): the Hive items' templates, every version of them, and the protocol passages. A file that is not .liquid is
// delivered as written, so what looks like a variable in it is text.
import { isRefusal } from './custom-versions.js';
import { HIVE_ORIGIN, type ItemSources } from './item-sources.js';
import { readCatalogue, readItem } from './items-catalogue.js';
import type { PassageStore } from './passage-store.js';
import { parseTemplate } from './template.js';
import { namesRead } from './template-variables.js';
import type { CatalogueItem, VariableUse } from './types.js';

type Found = [name: string, use: VariableUse];
const LIQUID_SUFFIX = '.liquid';
const foundIn = (text: string, at: Omit<VariableUse, 'lines'>): Found[] => [...namesRead(parseTemplate(text))].map(([name, lines]) => [name, { ...at, lines }]);

async function itemUses(sources: ItemSources, item: CatalogueItem, version: string | null): Promise<Found[]> {
  const read = await readItem(sources, item.id, version);
  if (isRefusal(read)) return []; // removed while the list was read
  return read.files.filter((file) => file.path.endsWith(LIQUID_SUFFIX))
    .flatMap((file) => foundIn(file.text, { item: item.name, ...(version === null ? {} : { version }) }));
}

export async function readUses(sources: ItemSources, passages: Pick<PassageStore, 'list'>): Promise<Record<string, VariableUse[]>> {
  const items = (await readCatalogue(sources)).filter((item) => item.origin === HIVE_ORIGIN);
  const versions = items.flatMap((item) => [...(item.userCreated ? [] : [null]), ...item.versions.map((v) => v.name)].map((version) => ({ item, version })));
  const [ofItems, ofPassages] = await Promise.all([
    Promise.all(versions.map(({ item, version }) => itemUses(sources, item, version))),
    passages.list().then((list) => list.flatMap(({ id, text }) => foundIn(text, { passage: id }))),
  ]);
  const found = [...ofItems.flat(), ...ofPassages];
  return Object.fromEntries([...new Set(found.map(([name]) => name))].map((name) => [name, found.filter(([each]) => each === name).map(([, use]) => use)]));
}
