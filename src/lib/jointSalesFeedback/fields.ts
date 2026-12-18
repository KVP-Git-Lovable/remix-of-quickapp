/**
 * The shape of a joint sales feedback form, in one place.
 *
 * The voice fill needs to know exactly which answers are legal before it can
 * put anything in the form: a dropdown only renders a value that is character
 * for character one of its options, and a star field only accepts 1-5. The
 * model is asked for these values and its reply is then checked against them
 * here, so a near-miss ("excellent shelf space") is either mapped onto the real
 * option or dropped rather than written into the form as an answer that the
 * select cannot display and the scorer cannot score.
 *
 * Kept separate from the modal so it can be unit tested without rendering, and
 * so the edge function's prompt and this validation cannot drift apart - the
 * prompt is generated from the same lists.
 */

export const STAR_FIELDS = [
  'product_packaging_feedback',
  'product_sku_range_feedback',
  'product_quality_feedback',
  'service_feedback',
  'consumer_feedback',
] as const;

export const DROPDOWN_OPTIONS: Record<string, readonly string[]> = {
  placement_feedback: [
    'Excellent - Prime shelf space',
    'Good - Visible location',
    'Average - Needs improvement',
    'Poor - Not visible',
  ],
  willingness_to_grow_range: [
    'Highly willing - Ready to expand',
    'Willing - Open to new products',
    'Hesitant - Needs convincing',
    'Not willing - Satisfied with current',
  ],
  schemes_feedback: [
    'Highly effective - Driving sales',
    'Moderately effective',
    'Not very effective',
    'Needs better schemes',
  ],
  pricing_feedback: [
    'Very competitive',
    'Competitive',
    'Slightly higher than competitors',
    'Too expensive',
  ],
  promotion_vs_competition: [
    'Actively promotes us over competition',
    'Promotes equally with competition',
    'Prefers competition slightly',
    'Heavily promotes competition',
  ],
  product_usp_feedback: [
    'Clearly understands and promotes USP',
    'Aware of key USPs',
    'Limited awareness',
    'No awareness of USP',
  ],
};

export const DROPDOWN_FIELDS = Object.keys(DROPDOWN_OPTIONS);
export const NUMBER_FIELDS = ['order_increase_amount', 'monthly_potential_6months'] as const;
export const TEXT_FIELDS = ['joint_sales_impact'] as const;

export type JointSalesFeedbackFields = Record<string, string>;

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Map whatever the model said onto a real option, or return null.
 *
 * Exact match wins. Failing that the part before the dash is compared, because
 * that is the part a person actually says - "prime shelf space" rather than the
 * full "Excellent - Prime shelf space". Nothing else is accepted: a guess that
 * lands on the wrong option is worse than leaving the field for the rep, since
 * every one of these feeds the visit score.
 */
export function matchDropdown(field: string, raw: unknown): string | null {
  const options = DROPDOWN_OPTIONS[field];
  if (!options || typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;

  const exact = options.find((o) => o === value);
  if (exact) return exact;

  const wanted = squash(value);
  const insensitive = options.find((o) => squash(o) === wanted);
  if (insensitive) return insensitive;

  // Either half of "Label - Detail" on its own.
  const halves = options.find((o) => {
    const [label, detail] = o.split(' - ');
    return squash(label) === wanted || (detail !== undefined && squash(detail) === wanted);
  });
  return halves ?? null;
}

/** Stars are 1-5. Anything outside that, or not a number, is no answer. */
export function matchStars(raw: unknown): string | null {
  const n = typeof raw === 'number' ? raw : parseInt(String(raw ?? '').trim(), 10);
  if (!Number.isFinite(n)) return null;
  const clamped = Math.round(n);
  if (clamped < 1 || clamped > 5) return null;
  return String(clamped);
}

/**
 * Money as it is actually spoken on a visit: "fifty thousand", "1.5 lakh",
 * "₹25,000", "2 cr". Returned as a plain digit string because the form holds
 * these as text and parses them on submit.
 */
export function matchAmount(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).toLowerCase().trim();
  if (!s) return null;

  // Checked before the digits are pulled out, which would otherwise discard
  // the sign and turn "-5" into a valid 5.
  const negative = /^\s*-/.test(s);

  // "rs." has no word boundary after the dot, so the dot is matched explicitly
  // rather than relying on \b - otherwise "Rs. 1200" kept its dot and parsed
  // as 0.12.
  s = s.replace(/[₹,]/g, '').replace(/\brs\.?/g, ' ').trim();

  // The scale may be a separate word ("1.5 lakh") or stuck to the digits
  // ("25k"), where there is no word boundary between "5" and "k".
  const scales: [RegExp, number][] = [
    [/(?:^|[\s\d])(crores?|crs?)\b/, 10_000_000],
    [/(?:^|[\s\d])(lakhs?|lacs?)\b/, 100_000],
    [/(?:^|[\s\d])(thousand|k)\b/, 1_000],
  ];

  let multiplier = 1;
  for (const [pattern, factor] of scales) {
    const hit = s.match(pattern);
    if (hit) {
      multiplier = factor;
      s = s.replace(hit[1], ' ').trim();
      break;
    }
  }

  const num = parseFloat(s.replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(num) || num < 0 || negative) return null;

  const total = num * multiplier;
  if (total <= 0) return null;
  return String(Math.round(total));
}

/**
 * Keep only what the recording actually established.
 *
 * Fields the model left out, or answered with something that is not a real
 * option, are absent from the result rather than present and empty - the caller
 * merges this over the current form, and an empty string would wipe an answer
 * the rep had already given by hand.
 */
export function sanitiseParsedFeedback(parsed: unknown): JointSalesFeedbackFields {
  const out: JointSalesFeedbackFields = {};
  if (!parsed || typeof parsed !== 'object') return out;
  const input = parsed as Record<string, unknown>;

  for (const field of STAR_FIELDS) {
    const v = matchStars(input[field]);
    if (v !== null) out[field] = v;
  }
  for (const field of DROPDOWN_FIELDS) {
    const v = matchDropdown(field, input[field]);
    if (v !== null) out[field] = v;
  }
  for (const field of NUMBER_FIELDS) {
    const v = matchAmount(input[field]);
    if (v !== null) out[field] = v;
  }
  for (const field of TEXT_FIELDS) {
    const v = input[field];
    if (typeof v === 'string' && v.trim()) out[field] = v.trim();
  }
  return out;
}

/** Field name to the wording used on the form, for the "what I filled" list. */
export const FIELD_LABELS: Record<string, string> = {
  product_packaging_feedback: 'Packaging',
  product_sku_range_feedback: 'SKU range',
  product_quality_feedback: 'Product quality',
  service_feedback: 'Service',
  consumer_feedback: 'Consumer response',
  placement_feedback: 'Placement',
  willingness_to_grow_range: 'Willingness to grow range',
  schemes_feedback: 'Schemes',
  pricing_feedback: 'Pricing',
  promotion_vs_competition: 'Promotion vs competition',
  product_usp_feedback: 'Product USP',
  joint_sales_impact: 'Joint sales impact',
  order_increase_amount: 'Order increase',
  monthly_potential_6months: 'Monthly potential',
};
