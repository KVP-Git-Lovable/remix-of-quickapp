/* The choices and mandatory fields on the Add Retailer forms. Edited in
   Retailer Management > Form & Lists; stored in retailer_form_config. */

export interface RetailerFormConfig {
  retailTypes: string[];
  categories: string[];
  contactTitles: string[];
  allowCustomType: boolean;
  required: RequiredKey[];
}

/* `form` is the key the forms use for the value, and for its error message.
   Name, address and beat are not here: the database refuses a shop without
   them, so they are always mandatory. */
export const CONFIGURABLE_FIELDS = [
  { key: 'phone', label: 'Phone number', form: 'phone' },
  { key: 'gps', label: 'GPS location', form: 'location' },
  { key: 'retail_type', label: 'Retailer type', form: 'retailType' },
  { key: 'category', label: 'Category', form: 'category' },
  { key: 'contact_name', label: 'Contact name', form: 'contactName' },
  { key: 'contact_title', label: 'Contact title', form: 'contactTitle' },
  { key: 'gst_number', label: 'GST number', form: 'gstNumber' },
  { key: 'photo', label: 'Retailer photo', form: 'photo_url', hint: 'Not asked for while the phone has no network, because photos need one.' },
  { key: 'pincode', label: 'Pincode', form: 'pincode' },
  { key: 'city', label: 'City / Town', form: 'city' },
  { key: 'state', label: 'State', form: 'state' },
  { key: 'country', label: 'Country', form: 'country' },
  { key: 'territory', label: 'Territory', form: 'territory' },
  { key: 'parent_type', label: 'Parent type', form: 'parentType', hint: 'Full Add Retailer form only.' },
] as const;

export type RequiredKey = (typeof CONFIGURABLE_FIELDS)[number]['key'];

/** Used until the saved settings have been read once on this device. */
export const DEFAULT_RETAILER_FORM_CONFIG: RetailerFormConfig = {
  retailTypes: [
    'Individual stall', 'Kirana store', 'Super market', 'Grocery Store', 'Convenience Store',
    'Provision Store', 'General Store', 'Bakery', 'Milk Parlour', 'Hotel', 'Restaurants',
    'Catering Services', 'Business Office', 'Others',
  ],
  categories: ['Category A', 'Category B', 'Category C'],
  contactTitles: ['Shop owner', 'Support staff', 'Family member', 'Others'],
  allowCustomType: false,
  required: ['phone', 'gps', 'retail_type', 'category', 'parent_type'],
};

const cleanList = (raw: unknown, fallback: string[]): string[] => {
  if (!Array.isArray(raw)) return fallback;
  const out: string[] = [];
  for (const item of raw) {
    const value = typeof item === 'string' ? item.trim() : '';
    if (value && !matchOption(out, value)) out.push(value);
  }
  return out.length ? out : fallback;
};

export function configFromRow(row: any): RetailerFormConfig {
  const d = DEFAULT_RETAILER_FORM_CONFIG;
  if (!row) return d;
  return {
    retailTypes: cleanList(row.retail_types, d.retailTypes),
    categories: cleanList(row.categories, d.categories),
    contactTitles: cleanList(row.contact_titles, d.contactTitles),
    allowCustomType: !!row.allow_custom_type,
    required: Array.isArray(row.required_fields)
      ? CONFIGURABLE_FIELDS.map((f) => f.key).filter((k) => row.required_fields.includes(k))
      : d.required,
  };
}

export const configToRow = (c: RetailerFormConfig) => ({
  retail_types: c.retailTypes,
  categories: c.categories,
  contact_titles: c.contactTitles,
  allow_custom_type: c.allowCustomType,
  required_fields: c.required,
});

/** The list's own spelling of a value, ignoring capitals and outer spaces. */
export function matchOption(options: string[], value?: string | null): string | undefined {
  const v = (value || '').trim().toLowerCase();
  return v ? options.find((o) => o.trim().toLowerCase() === v) : undefined;
}

/** Choices for a picker. A shop's present value stays even if it left the list. */
export function optionsWith(options: string[], value?: string | null): string[] {
  const v = (value || '').trim();
  return v && !matchOption(options, v) ? [v, ...options] : options;
}

const isBlank = (v: unknown) => v === null || v === undefined || String(v).trim() === '';

/**
 * Messages for mandatory fields left empty, keyed by form field.
 * `shown` limits the check to the fields a form has, so a rep is never
 * stopped by a box that is not on their screen.
 */
export function missingRequired(
  config: RetailerFormConfig,
  values: Record<string, unknown>,
  opts: { offline?: boolean; shown?: RequiredKey[] } = {},
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const f of CONFIGURABLE_FIELDS) {
    if (!config.required.includes(f.key)) continue;
    if (opts.shown && !opts.shown.includes(f.key)) continue;
    if (f.key === 'photo' && opts.offline) continue;
    if (f.key === 'gps') {
      if (isBlank(values.latitude) || isBlank(values.longitude)) {
        errors[f.form] = "GPS location is required - please tap 'Get Location' button";
      }
    } else if (isBlank(values[f.form])) {
      errors[f.form] = `${f.label} is required`;
    }
  }
  return errors;
}
