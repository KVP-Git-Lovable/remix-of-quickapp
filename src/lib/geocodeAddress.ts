import { resolveState } from './indianStates';

/**
 * The structured fields hiding inside a reverse-geocode result.
 *
 * Both Add Retailer forms asked Nominatim for `addressdetails=1`, which returns
 * postcode, state, district and town as separate fields -- then joined them
 * into one string and threw the structure away. So tapping the GPS pin filled
 * a readable address and left Pincode, City, State and Country empty, even
 * though every one of them had just been fetched.
 */
export type GeoParts = {
  pincode?: string;
  city?: string;
  state?: string;
  country?: string;
  district?: string;
};

/** Nominatim's `address` object -> the fields the retailer form stores. */
export function partsFromNominatim(address: Record<string, any> | null | undefined): GeoParts {
  const a = address || {};
  const out: GeoParts = {};

  // Indian pincodes are six digits; anything else is another country's format
  // and would only put junk in a field the invoice reads.
  const pin = String(a.postcode || '').replace(/\D/g, '');
  if (pin.length === 6) out.pincode = pin;

  // Smallest real settlement first, then the city. `suburb`/`neighbourhood`
  // are a last resort only: Ladyhill is a locality inside Mangaluru, and the
  // City box wants the town a shop's address is written with.
  const city = a.village || a.town || a.city || a.suburb || a.neighbourhood;
  if (city) out.city = String(city);

  const district = a.state_district || a.county;
  if (district) out.district = String(district);

  /* Resolved, not copied: the picker only accepts its own canonical names, and
     the resolved one carries the GST state code that decides CGST+SGST vs IGST.
     An unrecognised spelling is dropped rather than written through -- when a
     pincode came back too, pincode_master fills the state more reliably. */
  const state = a.state ? resolveState(String(a.state))?.name : undefined;
  if (state) out.state = state;

  if (a.country) out.country = String(a.country);

  return out;
}
