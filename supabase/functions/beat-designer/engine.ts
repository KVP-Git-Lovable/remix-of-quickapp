// Beat Designer maths: clustering, drive order, and the naming helpers.
// Kept apart from the handler so the request plumbing stays readable.

export type Shop = {
  id: string; name: string; phone: string | null; address: string | null;
  latitude: number | null; longitude: number | null;
  beat_id: string | null; beat_name: string | null;
  x?: number; y?: number; k?: number;
};

export const R_LAT_KM = 110.574;
export const kxFor = (lat: number) => 111.320 * Math.cos((lat * Math.PI) / 180);
export const dist = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);

/* ------------------------------------------------------------------ clustering */
// Capacity-constrained k-means: every beat ends up between min and max shops.
export function clusterShops(pts: Shop[], k: number, minC: number, maxC: number, seed = 7) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const N = pts.length;
  const P = pts.map((p) => ({ x: p.x!, y: p.y! }));

  const init = () => {
    const c = [P[Math.floor(rnd() * N)]];
    while (c.length < k) {
      const dd = P.map((p) => Math.min(...c.map((q) => dist(p, q) ** 2)));
      const t = dd.reduce((a, b) => a + b, 0);
      let x = rnd() * t, i = 0;
      for (; i < N; i++) { x -= dd[i]; if (x <= 0) break; }
      c.push(P[Math.min(i, N - 1)]);
    }
    return c;
  };

  const assign = (cent: { x: number; y: number }[]) => {
    const dm = P.map((p) => cent.map((c) => dist(p, c)));
    // best / second-best worked out once, not inside the sort comparator
    const gap = new Array(N);
    for (let i = 0; i < N; i++) {
      let b1 = Infinity, b2 = Infinity;
      for (let c = 0; c < k; c++) { const v = dm[i][c]; if (v < b1) { b2 = b1; b1 = v; } else if (v < b2) b2 = v; }
      gap[i] = (b2 === Infinity ? 0 : b2) - b1;
    }
    // shops with the most to lose from a second choice get to pick first
    const order = [...Array(N).keys()].sort((a, b) => gap[b] - gap[a]);
    const lab = new Array(N).fill(-1), cnt = new Array(k).fill(0);
    for (const i of order) {
      const pref = [...Array(k).keys()].sort((a, b) => dm[i][a] - dm[i][b]);
      for (const c of pref) if (cnt[c] < maxC) { lab[i] = c; cnt[c]++; break; }
      if (lab[i] === -1) { const c = pref[0]; lab[i] = c; cnt[c]++; }
    }
    // pull the nearest spare shops into any beat that came out under the minimum
    for (let guard = 0; guard < 8000; guard++) {
      const small = [...Array(k).keys()].filter((c) => cnt[c] < minC);
      if (!small.length) break;
      const c = small.reduce((a, b) => (cnt[a] <= cnt[b] ? a : b));
      const cand = [...Array(N).keys()].filter((i) => lab[i] !== c && cnt[lab[i]] > minC);
      if (!cand.length) break;
      const i = cand.reduce((a, b) => (dm[a][c] - dm[a][lab[a]] <= dm[b][c] - dm[b][lab[b]] ? a : b));
      cnt[lab[i]]--; lab[i] = c; cnt[c]++;
    }
    return { lab, dm };
  };

  let best: { cost: number; lab: number[] } | null = null;
  const restarts = N > 600 ? 8 : N > 300 ? 12 : 20;
  for (let t = 0; t < restarts; t++) {
    let cent = init();
    for (let it = 0; it < 40; it++) {
      const { lab } = assign(cent);
      const next = cent.map((c, ci) => {
        const mem = P.filter((_, i) => lab[i] === ci);
        if (!mem.length) return c;
        return { x: mem.reduce((a, p) => a + p.x, 0) / mem.length, y: mem.reduce((a, p) => a + p.y, 0) / mem.length };
      });
      const moved = next.some((c, i) => dist(c, cent[i]) > 1e-9);
      cent = next;
      if (!moved) break;
    }
    const { lab, dm } = assign(cent);
    const cost = lab.reduce((a, c, i) => a + dm[i][c], 0);
    if (!best || cost < best.cost) best = { cost, lab: [...lab] };
  }
  return best!.lab;
}

/* ------------------------------------------------------------------ routing */
// Nearest-stop-next from the entry point, then straighten out the crossings (2-opt).
export function routeBeat(pts: Shop[], depot: { x: number; y: number } | null) {
  const n = pts.length;
  if (n <= 2) return pts;
  const d = (a: Shop, b: Shop) => Math.hypot(a.x! - b.x!, a.y! - b.y!);
  const anchor = depot ?? { x: pts[0].x!, y: pts[0].y! };
  let start = 0, bd = Infinity;
  pts.forEach((p, i) => { const v = Math.hypot(p.x! - anchor.x, p.y! - anchor.y); if (v < bd) { bd = v; start = i; } });

  const left = new Set([...Array(n).keys()]); left.delete(start);
  const seq = [start];
  while (left.size) {
    const last = pts[seq[seq.length - 1]];
    let bi = -1, bv = Infinity;
    for (const i of left) { const v = d(last, pts[i]); if (v < bv) { bv = v; bi = i; } }
    seq.push(bi); left.delete(bi);
  }
  const L = (q: number[]) => { let t = 0; for (let i = 0; i < q.length - 1; i++) t += d(pts[q[i]], pts[q[i + 1]]); return t; };
  let cur = seq, base = L(cur), guard = 0, improved = true;
  while (improved && guard++ < 40) {
    improved = false;
    for (let a = 1; a < cur.length - 2; a++) {
      for (let b = a + 2; b <= cur.length; b++) {
        const cand = [...cur.slice(0, a), ...cur.slice(a, b).reverse(), ...cur.slice(b)];
        const nl = L(cand);
        if (nl < base - 1e-9) { cur = cand; base = nl; improved = true; }
      }
    }
  }
  return cur.map((i) => pts[i]);
}

/* ------------------------------------------------------------------ naming */
const NAME_NOISE = new Set([
  "dakshina kannada", "karnataka", "india", "hassan", "district", "main road", "mandya",
  "kerala", "kasaragod", "udupi district", "unnamed road", "state highway", "national highway",
]);

export function localitiesFromAddresses(shops: Shop[], top = 5) {
  const tally = new Map<string, number>();
  for (const s of shops) {
    for (const raw of (s.address || "").split(",")) {
      const seg = raw.trim();
      if (!seg || seg.length < 4 || /\d/.test(seg)) continue;
      if (NAME_NOISE.has(seg.toLowerCase())) continue;
      const t = seg.replace(/\s+/g, " ");
      tally.set(t, (tally.get(t) || 0) + 1);
    }
  }
  return [...tally.entries()].sort((a, b) => b[1] - a[1]).slice(0, top)
    .map(([name, count]) => ({ name, count }));
}

export async function googlePlace(lat: number, lng: number, key: string): Promise<string | null> {
  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}` +
      `&result_type=locality|sublocality|neighborhood|administrative_area_level_3&key=${key}`;
    const r = await fetch(url);
    const d = await r.json();
    if (d.status !== "OK" || !d.results?.length) return null;
    const want = ["locality", "sublocality", "neighborhood", "administrative_area_level_3"];
    for (const w of want) {
      for (const res of d.results) {
        const c = (res.address_components || []).find((x: any) => (x.types || []).includes(w));
        if (c?.long_name) return c.long_name;
      }
    }
    return d.results[0]?.address_components?.[0]?.long_name ?? null;
  } catch { return null; }
}

export type NameIn = {
  seq: number; google: string | null;
  localities: { name: string; count: number }[]; oldBeats: string[]; count: number;
};
export type NameOut = { seq: number; name: string; alternatives?: string[]; why?: string };

export async function aiNames(input: NameIn[], apiKey: string): Promise<NameOut[]> {
  const brief = input.map((b) =>
    `Beat ${b.seq}: ${b.count} shops. Google calls the centre "${b.google ?? "unknown"}". ` +
    `Places in the shop addresses: ${b.localities.map((l) => `${l.name} (${l.count})`).join(", ") || "none"}. ` +
    `Existing beat names the shops came from: ${b.oldBeats.join(", ") || "none"}.`
  ).join("\n");

  const prompt =
`You are naming field-sales beats for a distributor in coastal Karnataka, India.
For each beat below give a short beat name a salesman would recognise: the one or two real place names that best describe where those shops are, joined by a dash. 2 to 4 words. No words like "beat", "route", "zone", "cluster", "area", no numbers, no district or state names.
Prefer the Google place name when it fits the shop addresses; otherwise use the strongest place from the addresses.
Every beat must get a DIFFERENT name - if two beats sit in the same town, separate them with the next place in each (for example "Bantwal Town" and "Bantwal - Jakribettu").

${brief}

Reply with JSON only, no prose: {"names":[{"seq":1,"name":"...","alternatives":["...","..."],"why":"one short sentence"}]}`;

  const resp = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "google/gemini-2.5-pro",
      messages: [{ role: "user", content: prompt }],
      temperature: 0.2,
    }),
  });
  if (!resp.ok) throw new Error(`AI naming failed (${resp.status})`);
  const d = await resp.json();
  const txt: string = d.choices?.[0]?.message?.content ?? "";
  const m = txt.match(/\{[\s\S]*\}/);
  if (!m) throw new Error("AI naming returned no JSON");
  return JSON.parse(m[0]).names as NameOut[];
}
