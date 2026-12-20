import { Button } from '@/components/ui/button';
import { t } from '@/i18n';
import { policyUrl } from '@/lib/telemetry';

/** The link to the privacy policy (#761), in the text it sits in or on its own. */
export function PolicyLink({ className = '' }: { className?: string }) {
  return (
    <Button type="button" variant="link" size="xs" className={`h-auto p-0 ${className}`} onClick={() => window.open(policyUrl(), '_blank', 'noreferrer')}>{t('telemetry.policy')}</Button>
  );
}
