import { isInRange } from '../../../template-variables';
import { Input } from '@/components/ui/input';
import { t } from '@/i18n';
import { acceptedWords, numberOf, type Range } from '@/lib/integer-variable';

interface NumberValueProps {
  raw: string; range: Range; label: string; className?: string;
  onChange(raw: string): void;
}

/** An integer's field (#1221): red with what it accepts under it while the raw is no integer of the range. A saved value that is no number at
 * all, such as a yes/no from before, needs a text input: a number input would show it as empty. */
export function NumberValue({ raw, range, label, className = '', onChange }: NumberValueProps) {
  const isRefused = raw !== '' && !isInRange(numberOf(raw), range);
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <Input
        type={Number.isFinite(Number(raw)) ? 'number' : 'text'} min={range.min} max={range.max} step={1}
        aria-label={label} aria-invalid={isRefused || undefined} value={raw}
        onChange={(event) => onChange(event.target.value)} className={`h-7 px-2 font-mono text-xs ${isRefused ? 'text-destructive' : ''} ${className}`}
      />
      {isRefused && <span role="alert" className="text-destructive">{t('variables.integer.mustBe', { accepted: acceptedWords(range) })}</span>}
    </span>
  );
}
