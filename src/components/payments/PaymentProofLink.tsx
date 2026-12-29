import { useState } from 'react';
import { toast } from 'sonner';
import { getSignedStorageUrl } from '@/utils/storageUtils';
import { cn } from '@/lib/utils';

/**
 * Opens a collected payment's proof photo.
 *
 * The photo lives in the private `expense-bills` bucket, so what is stored on
 * the collection is a PATH, not a URL -- dropping it straight into an href
 * opened a broken page. It is signed here, on click, so nothing is signed
 * that nobody opens. Rows written before this still hold a full URL, and
 * those are passed through untouched.
 */
export function PaymentProofLink({
  path,
  className,
  children = 'Proof',
}: {
  path?: string | null;
  className?: string;
  children?: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  if (!path) return null;

  const open = async (e: React.MouseEvent) => {
    e.preventDefault();
    // These links sit inside rows that are themselves clickable.
    e.stopPropagation();

    const show = (url: string) => {
      const w = window.open(url, '_blank', 'noopener');
      // A blocked popup must not look like a failure that lost the proof.
      if (!w) window.location.href = url;
    };

    setBusy(true);
    try {
      /* Resolves both shapes: a bare path in expense-bills (what is written
         now) and a full public storage URL (what older rows hold, whichever
         bucket they name). Either way the viewer gets a signed URL. */
      const url = await getSignedStorageUrl(path, 'expense-bills', 300);
      show(url);
    } catch (error) {
      console.error('Error signing payment proof:', error);
      toast.error("Couldn't open the payment proof.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      onClick={open}
      disabled={busy}
      className={cn('text-primary underline disabled:opacity-50', className)}
    >
      {busy ? 'Opening…' : children}
    </button>
  );
}
