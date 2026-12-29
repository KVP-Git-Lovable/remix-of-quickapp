/**
 * One definition of "near expiry", shared by everything that reports it.
 *
 * The summary card and the stock table's "Expiring soon" filter have to agree:
 * a user who sees a figure on the card clicks through expecting to find the
 * stock behind it. Two separate constants would drift the first time one was
 * tuned.
 */

/** Anything inside this many days is worth counting down to. */
export const NEAR_EXPIRY_DAYS = 30;

/** Whole days from today to a date; negative once it has passed. Compared
 *  date-to-date, so a batch expiring today reads as 0 all day rather than
 *  flipping to expired at noon. */
export const daysUntil = (iso: string): number => {
  const d = new Date(iso);
  const a = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const now = new Date();
  const b = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((a - b) / 86400000);
};

/** Still sellable, but inside the window. Already-expired stock is NOT near
 *  expiry -- it has its own card, and counting it twice would overstate what
 *  is still worth shifting. */
export const isNearExpiry = (iso: string | null | undefined): boolean => {
  if (!iso) return false;
  const d = daysUntil(iso);
  return d >= 0 && d <= NEAR_EXPIRY_DAYS;
};
