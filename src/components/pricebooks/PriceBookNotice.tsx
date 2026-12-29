import { AlertTriangle } from 'lucide-react';

/** Shown on an order screen when the customer has nothing they can order. */
export function PriceBookNotice({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-foreground">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
      <p>{message}</p>
    </div>
  );
}
