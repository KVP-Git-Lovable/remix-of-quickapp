import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { databaseForCaller, type DbOptions } from "../_shared/organizationDb.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3.23.8";
import { canViewCompetency, GatewayError, generateJson, getCaller } from "../_shared/competencyAccess.ts";

type Resource = { title: string; url: string; type: 'video' | 'article' };

// Real YouTube searches (never placeholder links) for each competency.
const yt = (q: string) => `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
const learningResources: Record<string, Resource[]> = {
  visit_discipline: [
    { title: "Beat planning and store visit routine for FMCG sales", url: yt("FMCG beat planning store visit routine sales representative"), type: 'video' },
    { title: "Time management for field sales", url: yt("time management field sales executive"), type: 'video' },
  ],
  order_conversion: [
    { title: "How to convert a retailer visit into an order", url: yt("how to take more orders from retailers FMCG sales"), type: 'video' },
    { title: "Objection handling with kirana retailers", url: yt("objection handling retailer kirana sales"), type: 'video' },
  ],
  productivity: [
    { title: "Increase productive calls per day", url: yt("increase productive calls per day FMCG sales"), type: 'video' },
    { title: "Route planning for sales reps", url: yt("route planning sales representative"), type: 'video' },
  ],
  coverage: [
    { title: "Territory and outlet coverage in FMCG", url: yt("FMCG outlet coverage territory management"), type: 'video' },
    { title: "Beat planning strategy", url: yt("beat planning strategy FMCG distribution"), type: 'video' },
  ],
  attendance: [
    { title: "Daily habits of successful field sales reps", url: yt("daily routine successful field sales representative"), type: 'video' },
  ],
  collection_efficiency: [
    { title: "Collecting payments from retailers politely", url: yt("how to collect payment from retailers sales"), type: 'video' },
    { title: "Managing retailer credit", url: yt("retailer credit management FMCG distributor"), type: 'video' },
  ],
};
const ALIASES: Record<string, string> = { FSE_DISCIPLINE: 'visit_discipline', FSE_PRODUCTIVITY: 'order_conversion', FSE_TERRITORY_COVERAGE: 'coverage', FSE_COLLECTION: 'collection_efficiency' };
const resourcesFor = (code: string): Resource[] => learningResources[code] ?? learningResources[ALIASES[code] ?? ''] ?? [
  { title: "FMCG field sales skills", url: yt("FMCG field sales skills training"), type: 'video' },
];

const Body = z.object({
  userId: z.string().uuid(),
  competencyId: z.string().uuid(),
  monthYear: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
  language: z.string().max(5).optional(),
}).passthrough();

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const str = { type: "string" };
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "actionItems", "retailerInsights", "productInsights"],
  properties: {
    summary: str,
    actionItems: { type: "array", items: str },
    retailerInsights: { type: "array", items: str },
    productInsights: { type: "array", items: str },
  },
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const parsed = Body.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return json({ error: parsed.error.flatten().fieldErrors }, 400);
    const { userId, competencyId } = parsed.data;
    const language = parsed.data.language ?? 'en';
    const monthYear = `${parsed.data.monthYear.slice(0, 7)}-01`;

    const supabase = await databaseForCaller(req, (o?: DbOptions) => createClient(
      Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, o,
    ), corsHeaders);
    if (supabase instanceof Response) return supabase;
    const caller = await getCaller(supabase, req);
    if (!caller) return json({ error: "Please sign in again" }, 401);
    if (!(await canViewCompetency(supabase, caller, userId))) return json({ error: "You can only view tips for yourself or your team" }, 403);

    const apiKey = Deno.env.get("LOVABLE_API_KEY");
    if (!apiKey) return json({ error: "AI is not configured for this app" }, 500);

    // Always read the stored score server-side instead of trusting the browser.
    const { data: row } = await supabase.from('user_competency_monthly_scores')
      .select('score, raw_metrics, competency_templates(competency_name, competency_code)')
      .eq('user_id', userId).eq('competency_template_id', competencyId).eq('month_year', monthYear).maybeSingle();
    if (!row) return json({ error: "No score for this competency in this month" }, 404);
    const tpl: any = (row as any).competency_templates ?? {};
    const code = String(tpl.competency_code ?? '');
    const raw: any = (row as any).raw_metrics ?? {};
    const parts = (raw.components ?? []).filter((c: any) => c.applicable)
      .map((c: any) => ({ part: c.label, result: c.value, points: `${c.earned}/${c.max}`, lost: Math.round((c.max - c.earned) * 10) / 10 }))
      .sort((a: any, b: any) => b.lost - a.lost);

    // Fetch user's retailer data
    const { data: retailers } = await supabase
      .from('retailers')
      .select('id, retailer_name, monthly_potential')
      .eq('user_id', userId)
      .order('monthly_potential', { ascending: false })
      .limit(10);

    const { data: orders } = await supabase
      .from('orders')
      .select('retailer_id, total_amount, items:order_items!order_items_order_id_fkey(product_id, quantity)')
      .eq('user_id', userId)
      .gte('created_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString())
      .limit(50);

    const { data: topProducts } = await supabase
      .from('order_items')
      .select('product_id, products(name)')
      .limit(20);

    const retailerInsights = analyzeRetailers(retailers || [], orders || []);
    const productInsights = analyzeProducts(orders || [], topProducts || []);

    const langName = getLanguageName(language);
    const system = `You are a practical FMCG field sales coach in India.
Rules:
- Use ONLY the facts given; quote numbers exactly as given. Never invent stores, products or figures.
- Focus on the parts that lost the most points.
- summary: 2 short sentences. actionItems: 4 concrete actions a rep can do on their beat this month, each under 20 words.
- retailerInsights and productInsights: up to 2 each, rewritten from the given analysis lines only; return an empty list when none are given.
- ${language !== 'en' ? `Write everything in ${langName}.` : 'Write in simple English.'} No markdown.`;

    const ai = await generateJson<{ summary: string; actionItems: string[]; retailerInsights: string[]; productInsights: string[] }>({
      apiKey,
      system,
      user: `Competency: ${tpl.competency_name}
Score: ${Math.round(Number(row.score))}%
Parts of the score (json, biggest loss first): ${JSON.stringify(parts)}
Retailer analysis: ${JSON.stringify(retailerInsights)}
Product analysis: ${JSON.stringify(productInsights)}`,
      name: "improvement_tips",
      schema: SCHEMA,
      signal: req.signal,
    });

    return json({ success: true, recommendations: { ...ai, resources: resourcesFor(code) } });
  } catch (e) {
    if (e instanceof GatewayError) return json({ error: e.message }, e.status === 401 ? 500 : e.status);
    console.error("[competency-improvement-tips]", e);
    return json({ error: (e as Error)?.message ?? "Failed to generate tips" }, 500);
  }
});

function analyzeRetailers(retailers: any[], orders: any[]): string[] {
  const insights: string[] = [];
  
  // Find high-potential, low-order retailers
  const orderByRetailer = new Map<string, number>();
  orders.forEach(o => {
    const current = orderByRetailer.get(o.retailer_id) || 0;
    orderByRetailer.set(o.retailer_id, current + (o.total_amount || 0));
  });

  retailers.forEach(r => {
    const orderValue = orderByRetailer.get(r.id) || 0;
    const potential = r.monthly_potential || 10000;
    const achievement = (orderValue / potential) * 100;
    
    if (achievement < 50 && potential > 5000) {
      insights.push(`Focus on ${r.retailer_name} - only ${achievement.toFixed(0)}% of ₹${potential.toLocaleString()} potential achieved`);
    }
  });

  if (insights.length === 0) {
    // no retailer flags
  }

  return insights.slice(0, 5);
}

function analyzeProducts(orders: any[], topProducts: any[]): string[] {
  const insights: string[] = [];
  
  // Count products sold by user
  const productsSold = new Set<string>();
  orders.forEach(o => {
    (o.items || []).forEach((item: any) => {
      if (item.product_id) productsSold.add(item.product_id);
    });
  });

  // Find products others sell that user doesn't
  const topProductIds = new Set(topProducts.map(p => p.product_id));
  const missing = [...topProductIds].filter(id => !productsSold.has(id));
  
  if (missing.length > 0) {
    const missingProducts = topProducts.filter(p => missing.includes(p.product_id));
    missingProducts.slice(0, 3).forEach(p => {
      insights.push(`Try selling ${p.products?.name || 'this product'} - it's popular with other colleagues`);
    });
  }

  if (insights.length === 0) {
    // no product flags
  }

  return insights.slice(0, 5);
}

function getLanguageName(code: string): string {
  const names: Record<string, string> = {
    hi: 'Hindi',
    kn: 'Kannada',
    gu: 'Gujarati',
    mr: 'Marathi',
    ta: 'Tamil',
    te: 'Telugu',
    ml: 'Malayalam'
  };
  return names[code] || 'English';
}

