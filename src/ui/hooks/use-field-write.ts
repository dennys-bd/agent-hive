import { useState } from 'react';
import type { FieldValue, ItemField } from '../../types';
import { type FieldAnswer, writeField } from '@/hooks/use-item-fields';

/** One editor's writes, one at a time (#686): busy while in flight, so a field's own writes never overtake each other. A refusal is
 * writeField's toast, and the editor keeps showing the value it had. The answer says whether the source took it (#1253): the long text
 * dialog stays open on a refusal. */
export function useFieldWrite(itemId: string, field: ItemField, onWritten: (answer: FieldAnswer) => void): { isBusy: boolean; write(value: FieldValue): Promise<boolean> } {
  const [isBusy, setIsBusy] = useState(false);
  const write = async (value: FieldValue): Promise<boolean> => {
    setIsBusy(true);
    const answer = await writeField(itemId, field.name, value);
    setIsBusy(false);
    if (answer !== undefined) onWritten(answer);
    return answer !== undefined;
  };
  return { isBusy, write };
}
