// #576 decision 15: a disabled item's reason on a second line in 12px muted, the one shape trocar workspace › has had since #179
export function Reasoned({ label, reason }: { label: string; reason?: string }) {
  return (
    <span className="flex flex-col">
      {label}
      {reason !== undefined && <span className="text-muted-foreground text-xs">{reason}</span>}
    </span>
  );
}
