// Turns what a rep said after a joint visit into joint sales feedback fields.
//
// The transcript arrives already converted to text by the browser's speech
// recognition (same approach as the voice order entry), so this only has to do
// the understanding part: pick out which of the fourteen questions the rep
// actually answered and express each answer in the exact words the form
// accepts.
//
// Anything the rep did not mention is left out. A half-remembered guess here
// would be written into a scored field, so "not said" has to stay "not said" —
// the client re-checks every value against the same lists before it fills
// anything in.

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Mirrors src/lib/jointSalesFeedback/fields.ts. Edge functions cannot import
// from src, so the lists are repeated here and the client validates the reply
// against its own copy — a drift between the two can only drop a field, never
// write a value the form will not accept.
const DROPDOWN_OPTIONS: Record<string, string[]> = {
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

const STAR_FIELDS: Record<string, string> = {
  product_packaging_feedback: 'how good the packaging is',
  product_sku_range_feedback: 'how good the SKU / pack range is',
  product_quality_feedback: 'how good the product quality is',
  service_feedback: 'how good our service to this shop is',
  consumer_feedback: 'how well consumers are responding',
};

const buildPrompt = () => {
  const stars = Object.entries(STAR_FIELDS)
    .map(([field, meaning]) => `- ${field}: whole number 1-5 (1 worst, 5 best) — ${meaning}`)
    .join('\n');
  const dropdowns = Object.entries(DROPDOWN_OPTIONS)
    .map(([field, options]) => `- ${field}: EXACTLY one of ${options.map((o) => `"${o}"`).join(' | ')}`)
    .join('\n');

  return `You read a sales representative's spoken notes from a joint retail visit and turn them into form answers.

Return ONLY a JSON object. No prose, no markdown fence.

Rating fields:
${stars}

Choice fields — copy the option text character for character, do not invent wording:
${dropdowns}

Other fields:
- order_increase_amount: the extra order value won on this visit, digits only (the rep may say "fifty thousand", "1.5 lakh", "25k")
- monthly_potential_6months: the monthly business this shop could give in six months, digits only
- joint_sales_impact: one or two sentences on what the joint visit itself changed

Rules, in order of importance:
1. OMIT any field the rep did not actually address. An omitted field is correct; a guessed field is not. Most recordings will fill only a few fields.
2. Never output an empty string, null, 0, "N/A" or "not mentioned" — leave the key out instead.
3. For a choice field, only answer when the rep's meaning clearly matches one option. If they were vague, omit it.
4. The rep may mix English with Hindi or Kannada. Judge the meaning, and always answer in the English option text above.`;
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const { transcript } = await req.json();

    if (!transcript || typeof transcript !== 'string' || !transcript.trim()) {
      return new Response(
        JSON.stringify({ error: 'No transcript provided' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const apiKey = Deno.env.get('LOVABLE_API_KEY');
    if (!apiKey) {
      console.error('LOVABLE_API_KEY not configured');
      return new Response(
        JSON.stringify({ error: 'AI service is not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const response = await fetch('https://ai.gateway.lovable.dev/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'google/gemini-2.5-flash',
        messages: [
          { role: 'system', content: buildPrompt() },
          { role: 'user', content: `The rep said: "${transcript}"` },
        ],
        // The answers are drawn from fixed lists, so there is nothing to be
        // gained from creative sampling and a lot to lose.
        temperature: 0,
        response_format: { type: 'json_object' },
      }),
    });

    if (!response.ok) {
      const detail = await response.text();
      console.error('AI gateway error', response.status, detail);
      // 429 and 402 are the two the rep can act on, so they keep their meaning
      // instead of becoming a generic failure.
      const message = response.status === 429
        ? 'The AI service is busy. Try again in a moment.'
        : response.status === 402
          ? 'The AI service needs topping up before it can be used again.'
          : 'The AI service could not process that recording.';
      return new Response(
        JSON.stringify({ error: message }),
        { status: response.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
      );
    }

    const payload = await response.json();
    const content = payload?.choices?.[0]?.message?.content ?? '{}';

    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      // Some models still wrap JSON in a fence despite response_format.
      const match = String(content).match(/\{[\s\S]*\}/);
      parsed = match ? JSON.parse(match[0]) : {};
    }

    return new Response(
      JSON.stringify({ success: true, fields: parsed, transcript }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  } catch (error) {
    console.error('parse-joint-sales-feedback failed:', error);
    return new Response(
      JSON.stringify({ error: (error as Error).message ?? 'Could not read that recording' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
