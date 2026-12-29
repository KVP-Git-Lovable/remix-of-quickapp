import { supabase } from "@/integrations/supabase/client";
import { isInterstate } from "@/lib/indianStates";

export interface TaxJurisdiction {
  /** True only when both states are known AND differ. */
  isInterState: boolean;
  /** True when either side's state could not be determined at all. */
  unconfirmed: boolean;
  sellerState: string | null;
  buyerState: string | null;
}

/** Nothing known: bill as intrastate, the way the app always has. */
const UNKNOWN: TaxJurisdiction = {
  isInterState: false,
  unconfirmed: true,
  sellerState: null,
  buyerState: null,
};

/**
 * Which GST heads a sale to this retailer attracts.
 *
 * The place of supply decides it: same state means CGST + SGST, different
 * states mean IGST on the whole rate. They are alternatives, never both.
 *
 * "Billing from" is whoever the invoice actually goes out in the name of --
 * the distributor when the shop belongs to one that bills under its own
 * GSTIN, otherwise us -- so this asks the same RPC the invoice header does
 * rather than assuming the company. "Billing to" is the retailer.
 *
 * Both sides are read GSTIN-first: the registration number's leading two
 * digits are the state, and they are far more reliable than a free-text
 * state box that has held "Kerala", "kerala" and "Kerela" over the years.
 *
 * When either side is unknown the answer is deliberately intrastate rather
 * than a guess at IGST: it is what the app has always done, so switching a
 * tax head on missing data would quietly restate past orders. Callers that
 * need to say so can read `unconfirmed`.
 */
export async function resolveTaxJurisdiction(
  retailerId?: string | null,
): Promise<TaxJurisdiction> {
  if (!retailerId) return UNKNOWN;

  try {
    const [identityRes, retailerRes] = await Promise.all([
      supabase.rpc("invoice_identity_for_retailer", { p_retailer_id: retailerId }),
      supabase.from("retailers").select("state, gst_number").eq("id", retailerId).maybeSingle(),
    ]);

    const identity = identityRes.data as Record<string, any> | null;
    const retailer = retailerRes.data as Record<string, any> | null;

    // The RPC returns nulls when the caller is not signed in.
    const seller = identity?.gstin || identity?.state || null;
    const buyer = retailer?.gst_number || retailer?.state || null;

    const verdict = isInterstate(seller, buyer);
    if (verdict === null) {
      return { ...UNKNOWN, sellerState: seller, buyerState: buyer };
    }
    return {
      isInterState: verdict,
      unconfirmed: false,
      sellerState: seller,
      buyerState: buyer,
    };
  } catch (e) {
    // A wrong tax head is worse than the status quo, so fall back rather
    // than throw and block the order.
    console.error("Could not resolve the tax jurisdiction:", e);
    return UNKNOWN;
  }
}
