import { isInRange } from '../../../template-declaration';
import { Input } from '@/components/ui/input';
import { t } from '@/i18n';
import { acceptedWords, numberOf, type Range } from '@/lib/integer-variable';

interface NumberValueProps {
  raw: string; range: Range; label: string; emptyLabel?: string; className?: string; isDisabled?: boolean;
  isUntouched?: boolean; // the raw is the saved value: one the range does not take is red, with no message until it is edited
  onChange(raw: string): void;
}

/** An integer's field (#1221): red with what it accepts under it while the raw is no integer of the range. A saved value that is no number at
 * all, such as a yes/no from before, needs a text input: a number input would show it as empty. */
export function NumberValue({ raw, range, label, emptyLabel = '', className = '', isDisabled = false, isUntouched = false, onChange }: NumberValueProps) {
  const isRefused = raw !== '' && !isInRange(numberOf(raw), range);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <Input
        type={Number.isFinite(Number(raw)) ? 'number' : 'text'} min={range.min} max={range.max} step={1}
        aria-label={label} aria-invalid={isRefused || undefined} value={raw} placeholder={emptyLabel} disabled={isDisabled}
        onChange={(event) => onChange(event.target.value)} className={`h-7 px-2 font-mono text-xs placeholder:italic ${isRefused ? 'text-destructive' : ''} ${className}`}
      />
      {isRefused && !isUntouched && <span role="alert" className="text-destructive">{t('plugins.variables.integer.mustBe', { accepted: acceptedWords(range) })}</span>}
    </span>
  );
}
