// AI Beat Designer
// Cuts a rep's retailers into geographic beats, puts each beat into drive order,
// and names each beat from Google's own place names. Writes PROPOSALS only -
// nothing reaches the live beats until beat_design_apply() is called from the UI.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { databaseForCaller, type DbOptions } from "../_shared/organizationDb.ts";
import {
  Shop, R_LAT_KM, kxFor, dist, clusterShops, routeBeat,
  localitiesFromAddresses, googlePlace, aiNames, NameOut,
} from "./engine.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

/* ------------------------------------------------------------------ handler */
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const SB_URL = Deno.env.get("SUPABASE_URL")!;
    const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader) return json({ error: "Not signed in." }, 401);

    const asUser = createClient(SB_URL, ANON, { global: { headers: { Authorization: authHeader } } });
    const { data: userRes } = await asUser.auth.getUser();
    const uid = userRes?.user?.id;
    if (!uid) return json({ error: "Not signed in." }, 401);

    const body = await req.json().catch(() => ({}));
    const action: string = body.action ?? "plan";

    const { data: allowed } = await asUser.rpc("user_has_permission", {
      _user_id: uid,
      _object: "action_beat_designer",
      _perm: action === "resequence" ? "can_edit" : "can_read",
    });
    if (!allowed) return json({ error: "You do not have access to the Beat Designer." }, 403);

    const db = await databaseForCaller(req, (o?: DbOptions) => createClient(
      SB_URL, SERVICE, o,
    ), corsHeaders);
    if (db instanceof Response) return db;

    /* ---------- resequence one live beat ---------- */
    if (action === "resequence") {
      const beatUuid: string = body.beatId;
      if (!beatUuid) return json({ error: "beatId is required." }, 400);
      // the app passes either the beats.id uuid or the beats.beat_id code
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(beatUuid);
      const { data: beat } = await db.from("beats").select("id,beat_id,beat_name")
        .or(isUuid ? `id.eq.${beatUuid},beat_id.eq.${beatUuid}` : `beat_id.eq.${beatUuid}`)
        .maybeSingle();
      if (!beat) return json({ error: "Beat not found." }, 404);
      const { data: rs } = await db.from("retailers")
        .select("id,name,phone,address,latitude,longitude,beat_id,beat_name")
        .or(`beat_id.eq.${beat.beat_id},beat_id.eq.${beat.id}`);
      const shops = (rs ?? []).filter((r: Shop) => r.latitude != null && r.longitude != null) as Shop[];
      if (shops.length < 2) return json({ error: "This beat has fewer than 2 shops with GPS." }, 400);
      const lat0 = shops.reduce((a, r) => a + Number(r.latitude), 0) / shops.length;
      const kx = kxFor(lat0);
      shops.forEach((r) => { r.x = Number(r.longitude) * kx; r.y = Number(r.latitude) * R_LAT_KM; });
      const start = body.startLat != null && body.startLng != null
        ? { x: Number(body.startLng) * kx, y: Number(body.startLat) * R_LAT_KM } : null;
      const ordered = routeBeat(shops, start);
      let km = 0;
      for (let i = 1; i < ordered.length; i++) km += dist(ordered[i - 1] as any, ordered[i] as any);
      for (let i = 0; i < ordered.length; i++) {
        await db.from("retailers").update({ route_sequence: i + 1 }).eq("id", ordered[i].id);
      }
      return json({
        ok: true, beat: beat.beat_name, stops: ordered.length, route_km: Math.round(km * 10) / 10,
        order: ordered.map((o, i) => ({ stop: i + 1, id: o.id, name: o.name })),
      });
    }

    /* ---------- plan a whole territory ---------- */
    if (action !== "plan") return json({ error: `Unknown action "${action}".` }, 400);

    const ownerId: string | null = body.ownerId ?? null;
    const beatCount: number = Math.max(1, Math.min(60, Number(body.beatCount) || 13));
    const minPerBeat: number = Math.max(1, Number(body.minPerBeat) || 50);
    const maxPerBeat: number = Math.max(minPerBeat, Number(body.maxPerBeat) || Math.ceil(minPerBeat * 1.5));
    const excludeDuplicates: boolean = body.excludeDuplicates !== false;
    const extraExclude: string[] = Array.isArray(body.excludeRetailerIds) ? body.excludeRetailerIds : [];

    let q = db.from("retailers")
      .select("id,name,phone,address,latitude,longitude,beat_id,beat_name,status")
      .limit(20000);
    if (ownerId) q = q.eq("owner_id", ownerId);
    const { data: raw, error: rErr } = await q;
    if (rErr) throw rErr;

    let all = (raw ?? []).filter((r: any) => (r.status ?? "active") !== "inactive") as Shop[];
    const totalBefore = all.length;

    // leave duplicate records out of the plan the same way the clean-up does
    let duplicatesExcluded = 0;
    if (excludeDuplicates && ownerId) {
      const { data: dups } = await db.rpc("get_retailer_duplicate_groups", {
        p_user_id: ownerId, p_min_signals: 2, p_name_threshold: 0.55, p_metres: 120,
      });
      const drop = new Set((dups ?? []).filter((d: any) => !d.suggest_keep).map((d: any) => d.retailer_id));
      duplicatesExcluded = drop.size;
      all = all.filter((r) => !drop.has(r.id));
    }
    if (extraExclude.length) {
      const ex = new Set(extraExclude);
      all = all.filter((r) => !ex.has(r.id));
    }

    let placed = all.filter((r) => r.latitude != null && r.longitude != null);
    const noGps = all.filter((r) => r.latitude == null || r.longitude == null);

    // One mis-captured GPS point drags a whole beat across the map, so hold the
    // far-flung ones back and report them instead of planning around them.
    const outlierKm: number = Number(body.outlierKm) || 200;
    let badGps: Shop[] = [];
    if (placed.length > 8) {
      const med = (xs: number[]) => { const a = [...xs].sort((p, q) => p - q); return a[Math.floor(a.length / 2)]; };
      const mLat = med(placed.map((r) => Number(r.latitude)));
      const mLng = med(placed.map((r) => Number(r.longitude)));
      const kx0 = kxFor(mLat);
      const far = (r: Shop) =>
        Math.hypot((Number(r.longitude) - mLng) * kx0, (Number(r.latitude) - mLat) * R_LAT_KM);
      badGps = placed.filter((r) => far(r) > outlierKm);
      if (badGps.length && placed.length - badGps.length >= beatCount) {
        placed = placed.filter((r) => far(r) <= outlierKm);
      } else {
        badGps = [];
      }
    }

    if (placed.length < beatCount) {
      return json({ error: `Only ${placed.length} shops have GPS - not enough for ${beatCount} beats.` }, 400);
    }
    const feasible = placed.length >= beatCount * minPerBeat;

    const lat0 = placed.reduce((a, r) => a + Number(r.latitude), 0) / placed.length;
    const kx = kxFor(lat0);
    placed.forEach((r) => { r.x = Number(r.longitude) * kx; r.y = Number(r.latitude) * R_LAT_KM; });

    const effMin = feasible ? minPerBeat : Math.floor(placed.length / beatCount);
    const effMax = Math.max(effMin, Math.min(maxPerBeat, Math.ceil(placed.length / beatCount) + Math.ceil(minPerBeat * 0.5)));
    const lab = clusterShops(placed, beatCount, effMin, effMax);
    placed.forEach((r, i) => { r.k = lab[i]; });

    const depot = body.startLat != null && body.startLng != null
      ? { x: Number(body.startLng) * kx, y: Number(body.startLat) * R_LAT_KM }
      : { x: placed.reduce((a, r) => a + r.x!, 0) / placed.length, y: placed.reduce((a, r) => a + r.y!, 0) / placed.length };

    const groups: Shop[][] = [];
    for (let c = 0; c < beatCount; c++) {
      const mem = placed.filter((r) => r.k === c);
      if (mem.length) groups.push(routeBeat(mem, depot));
    }
    // number the beats west to east so they read like a map
    groups.sort((a, b) =>
      (a.reduce((s, r) => s + Number(r.longitude), 0) / a.length) -
      (b.reduce((s, r) => s + Number(r.longitude), 0) / b.length));

    const GKEY = Deno.env.get("GOOGLE_GEOCODING_API_KEY");
    const LKEY = Deno.env.get("LOVABLE_API_KEY");

    const meta = await Promise.all(groups.map(async (g, i) => {
      const clat = g.reduce((a, r) => a + Number(r.latitude), 0) / g.length;
      const clng = g.reduce((a, r) => a + Number(r.longitude), 0) / g.length;
      const lats = g.map((r) => Number(r.latitude)), lngs = g.map((r) => Number(r.longitude));
      const span = Math.hypot((Math.max(...lngs) - Math.min(...lngs)) * kx, (Math.max(...lats) - Math.min(...lats)) * R_LAT_KM);
      let km = 0; for (let j = 1; j < g.length; j++) km += dist(g[j - 1] as any, g[j] as any);
      const oldTally = new Map<string, number>();
      g.forEach((r) => { const k = r.beat_name || "(no beat)"; oldTally.set(k, (oldTally.get(k) || 0) + 1); });
      const oldBeats = [...oldTally.entries()].sort((a, b) => b[1] - a[1]);
      return {
        seq: i + 1, count: g.length,
        centre_lat: Math.round(clat * 1e6) / 1e6, centre_lng: Math.round(clng * 1e6) / 1e6,
        span_km: Math.round(span * 10) / 10, route_km: Math.round(km * 10) / 10,
        localities: localitiesFromAddresses(g),
        google: GKEY ? await googlePlace(clat, clng, GKEY) : null,
        oldBeats: oldBeats.map(([n, c]) => `${n} (${c})`),
        anchorOld: oldBeats[0]?.[0] ?? "(no beat)",
      };
    }));

    let names: NameOut[] = [];
    let nameSource = "google+ai";
    if (LKEY) {
      try {
        names = await aiNames(meta.map((m) => ({
          seq: m.seq, google: m.google, localities: m.localities, oldBeats: m.oldBeats, count: m.count,
        })), LKEY);
      } catch (_e) { names = []; }
    }
    if (names.length !== meta.length) {
      nameSource = GKEY ? "google" : "address";
      names = meta.map((m) => ({
        seq: m.seq,
        name: m.google ?? m.localities.slice(0, 2).map((l) => l.name).join(" - ") ?? `Beat ${m.seq}`,
        alternatives: m.localities.slice(0, 3).map((l) => l.name),
      }));
    }
    // never hand back two beats with the same name
    const seen = new Set<string>();
    names = names.map((n, i) => {
      let nm = (n.name || `Beat ${i + 1}`).trim();
      if (seen.has(nm.toLowerCase())) {
        const extra = meta[i].localities.find((l) => !nm.toLowerCase().includes(l.name.toLowerCase()));
        nm = extra ? `${nm} - ${extra.name}` : `${nm} ${meta[i].seq}`;
      }
      seen.add(nm.toLowerCase());
      return { ...n, name: nm };
    });

    /* ---------- save the draft ---------- */
    const { data: run, error: runErr } = await db.from("beat_design_runs").insert({
      created_by: uid,
      scope_owner_id: ownerId,
      scope_label: body.scopeLabel ?? null,
      params: { beatCount, minPerBeat, maxPerBeat, excludeDuplicates, effMin, effMax, nameSource },
      summary: {
        retailers_on_book: totalBefore,
        duplicates_excluded: duplicatesExcluded,
        unique_shops: all.length,
        placed_on_map: placed.length,
        no_gps: noGps.length,
        bad_gps: badGps.length,
        beats: groups.length,
        feasible,
        verdict: feasible
          ? `${placed.length} shops across ${groups.length} beats - about ${Math.round(placed.length / groups.length)} per beat, over your minimum of ${minPerBeat}.`
          : `${placed.length} shops cannot fill ${beatCount} beats of ${minPerBeat}. You would need ${beatCount * minPerBeat - placed.length} more shops, or ${Math.floor(placed.length / minPerBeat)} beats, or a minimum of ${Math.floor(placed.length / beatCount)}.`,
        shortfall: feasible ? 0 : beatCount * minPerBeat - placed.length,
        add_per_beat_to_reach_min: feasible ? 0 : Math.ceil((beatCount * minPerBeat - placed.length) / beatCount),
      },
    }).select().single();
    if (runErr) throw runErr;

    const beatRows = groups.map((g, i) => ({
      run_id: run.id, seq: i + 1,
      suggested_name: names[i]?.name ?? `Beat ${i + 1}`,
      final_name: names[i]?.name ?? `Beat ${i + 1}`,
      name_source: nameSource,
      name_options: [
        ...(meta[i].google ? [meta[i].google] : []),
        ...(names[i]?.alternatives ?? []),
        ...meta[i].localities.slice(0, 3).map((l) => l.name),
      ].filter((v, idx, arr) => v && arr.indexOf(v) === idx).slice(0, 5),
      retailer_count: g.length,
      centre_lat: meta[i].centre_lat, centre_lng: meta[i].centre_lng,
      span_km: meta[i].span_km, route_km: meta[i].route_km,
      localities: meta[i].localities,
      notes: names[i]?.why ?? null,
    }));
    const { data: savedBeats, error: bErr } = await db.from("beat_design_beats").insert(beatRows).select();
    if (bErr) throw bErr;
    const bySeq = new Map(savedBeats.map((b: any) => [b.seq, b]));

    const stopRows: any[] = [];
    groups.forEach((g, i) => {
      const db_ = bySeq.get(i + 1);
      g.forEach((r, j) => {
        stopRows.push({
          run_id: run.id, design_beat_id: db_.id, retailer_id: r.id, stop_no: j + 1,
          leg_km: j === 0 ? 0 : Math.round(dist(g[j - 1] as any, r as any) * 100) / 100,
          previous_beat_id: r.beat_id, previous_beat_name: r.beat_name,
          moved: (r.beat_name || "(no beat)") !== meta[i].anchorOld,
        });
      });
    });
    for (let i = 0; i < stopRows.length; i += 500) {
      const { error } = await db.from("beat_design_stops").insert(stopRows.slice(i, i + 500));
      if (error) throw error;
    }

    return json({
      ok: true,
      run_id: run.id,
      summary: run.summary,
      beats: savedBeats.sort((a: any, b: any) => a.seq - b.seq).map((b: any) => ({
        ...b, existing_beats: meta[b.seq - 1].oldBeats, google_place: meta[b.seq - 1].google,
      })),
      no_gps: noGps.map((r) => ({ id: r.id, name: r.name, beat_name: r.beat_name, address: r.address })),
      bad_gps: badGps.map((r) => ({
        id: r.id, name: r.name, beat_name: r.beat_name, address: r.address,
        latitude: r.latitude, longitude: r.longitude,
      })),
    });
  } catch (e) {
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
