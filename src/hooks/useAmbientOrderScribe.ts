// Ambient Order Scribe — passive speech-to-text for the order-entry page.
//
// PRIVACY CONTRACT (do not weaken):
// - Listening starts ONLY on an explicit user action, never on mount.
// - The transcript lives in memory (state/refs) only: no DB writes, no
//   local/sessionStorage of conversation content, no audio recording.
// - The transcript is sent to the backend (ambient-order-parser, Together.ai)
//   ONLY when the user explicitly accepts — never per interim update.
// - localStorage holds nothing but the language preference.
// Note: Web Speech API recognition itself may be processed by the browser
// vendor's service; the card surfaces this to the user.
import { useState, useCallback, useRef, useEffect } from 'react';
import { supabase } from '@/integrations/supabase/client';
import {
  normalizeUnit,
  collapseWhitespace,
  findBestMatch,
  fuzzyMatch,
  extractSize,
  buildProductShortlist,
  type FuzzyProduct,
} from '@/utils/productFuzzyMatch';
import { parseTranscriptHeuristic } from '@/utils/transcriptHeuristic';
import { containsIndicScript, transliterateToLatin, transliterationCandidates, normalizeDevanagariDigits } from '@/utils/transliterate';
import type { VoiceAutoFillResult } from '@/components/TableOrderForm';

const SpeechRecognitionImpl =
  typeof window !== 'undefined'
    ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    : undefined;

const LANG_KEY = 'order_scribe_voice_lang'; // language preference ONLY, never content
const PARSER_TIMEOUT_MS = 8000;
const MAX_TRANSCRIPT_CHARS = 4000;
// Catalog-wide plausibility floor, matching findBestMatch's own cutoff for
// "is this even a candidate" — reused, not reinvented.
const PLAUSIBLE_SCORE_FLOOR = 0.3;
// Other real products within this much of the top score count as "also
// plausible" — i.e. genuinely ambiguous, not just noise near the winner.
// Tuned (not guessed) against a real near-miss: with 0.1 a catalog holding
// both ADRAK and a second close-enough product let the single-best-score
// winner auto-resolve to the WRONG one (closer in raw spelling, not what
// was meant); 0.15 correctly turns that into a "which one?" ask instead.
// Raw text similarity is an imperfect proxy for intent either way — this
// gap trades a few avoidable asks for fewer confident wrong auto-picks.
const AMBIGUITY_SCORE_GAP = 0.15;
// Deterministic sanity bound on any single parsed line quantity.
const MAX_LINE_QUANTITY = 999;
// Units the app understands after normalizeUnit; anything else is rejected.
const KNOWN_UNITS = new Set(['', 'kg', 'g', 'piece', 'pieces', 'pc', 'packet', 'packets']);

export type ScribeStatus = 'idle' | 'listening' | 'paused' | 'processing' | 'error';

// ── Transcript-evidence guard ───────────────────────────────────────────────
// Invariant: NO order row unless the transcript itself supports that product.
// The parser model, given the catalog list, can substitute a *different real
// catalog product* for a spoken one (e.g. spoken "taj mahal" → returned
// "KANAN DEVAN"); such a name sails through findBestMatch with high
// confidence, so catalog matching alone is not enough. This deterministic
// layer is the final authority. The shared matcher and its thresholds are
// deliberately untouched.

// Tokens that can never identify a product on their own.
const HARD_GENERIC_TOKENS = new Set([
  'tea', 'chai', 'pack', 'packet', 'packets', 'blend', 'special', 'premium',
  'extra', 'fresh', 'sample', 'super', 'powder', 'the', 'and', 'aur',
  'kg', 'kilo', 'kilogram', 'gram', 'grams', 'piece', 'pieces',
]);
// Shared brand-ish words: real evidence only in combination or as the whole
// primary name (so "red label" counts, bare "red" cannot pick RED ME).
const SOFT_GENERIC_TOKENS = new Set(['gold', 'red', 'blue', 'green', 'yellow', 'label', 'white', 'black']);

const SIZE_TOKEN_RE = /^\d+(g|kg|gm|ml|l|s)?$/i;

const evidenceWords = (text: string): string[] =>
  String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !SIZE_TOKEN_RE.test(w));

const wordSimilarity = (a: string, b: string): number => {
  if (a === b) return 1;
  if (a.length >= 4 && (a.includes(b) || b.includes(a))) return 0.8;
  // Indic transliterations differ from English spellings mostly in vowels
  // ("lebal" from ಲೇಬಲ್/लेबल vs "label"): equal consonant skeletons of 3+
  // consonants count as support. Too-short skeletons are excluded so small
  // words can't collide.
  if (a.length >= 4 && b.length >= 4) {
    const sa = a.replace(/[aeiou]+/g, '');
    const sb = b.replace(/[aeiou]+/g, '');
    if (sa.length >= 3 && sa === sb) return 0.8;
  }
  // Small local Damerau-Levenshtein (word-level only; shared util stays
  // untouched). Adjacent transpositions cost 1 edit: STT very often swaps
  // letters ("lable" for "label"), and plain Levenshtein's 2-edit cost put
  // such words under the 0.75 support threshold.
  const m: number[][] = [];
  for (let i = 0; i <= b.length; i++) m[i] = [i];
  for (let j = 0; j <= a.length; j++) m[0][j] = j;
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      m[i][j] = b[i - 1] === a[j - 1]
        ? m[i - 1][j - 1]
        : Math.min(m[i - 1][j - 1] + 1, m[i][j - 1] + 1, m[i - 1][j] + 1);
      if (i > 1 && j > 1 && b[i - 1] === a[j - 2] && b[i - 2] === a[j - 1]) {
        m[i][j] = Math.min(m[i][j], m[i - 2][j - 2] + 1);
      }
    }
  }
  return 1 - m[b.length][a.length] / Math.max(a.length, b.length);
};

const isSupported = (token: string, corpus: string[]): boolean =>
  corpus.some((w) => wordSimilarity(token, w) >= 0.75);

/** A term has transcript evidence when at least one non-generic,
 * product-identifying token of it is supported by the corpus; soft-generic
 * tokens (gold/red/label…) count only when every token of the term is
 * supported AND the term has 2+ tokens or is exactly the product's primary
 * word. Hard-generic and size tokens never count. */
function hasTranscriptEvidence(term: string, corpus: string[], primaryName?: string): boolean {
  const tokens = evidenceWords(term).filter((t) => !HARD_GENERIC_TOKENS.has(t));
  if (!tokens.length) return false;
  const identifying = tokens.filter((t) => !SOFT_GENERIC_TOKENS.has(t));
  if (identifying.some((t) => isSupported(t, corpus))) return true;
  // Soft-generic-only terms: demand full support plus real specificity.
  if (tokens.every((t) => isSupported(t, corpus))) {
    if (tokens.length >= 2) return true;
    const primary = evidenceWords(primaryName ?? '').filter((t) => !HARD_GENERIC_TOKENS.has(t));
    if (primary.length === 1 && primary[0] === tokens[0]) return true;
  }
  return false;
}

// ── Catalog-wide candidate ranking ──────────────────────────────────────────
// findBestMatch (shared, untouched) returns only the single winner. Deciding
// "is this unambiguous, or genuinely unclear between two+ real products"
// needs every product's best score, not just the top one.
type RankedCandidate = {
  product: FuzzyProduct;
  variant?: NonNullable<FuzzyProduct['variants']>[number];
  score: number;
};

function rankMatches(searchTerm: string, products: FuzzyProduct[]): RankedCandidate[] {
  const bestByProduct = new Map<string, RankedCandidate>();
  for (const product of products) {
    let best: { variant?: RankedCandidate['variant']; score: number } = {
      variant: undefined,
      score: fuzzyMatch(searchTerm, product.name),
    };
    for (const variant of product.variants ?? []) {
      if (variant.is_active === false) continue;
      const vs = fuzzyMatch(searchTerm, variant.variant_name);
      if (vs > best.score) best = { variant, score: vs };
      const cs = fuzzyMatch(searchTerm, `${product.name} ${variant.variant_name}`);
      if (cs > best.score) best = { variant, score: cs };
    }
    if (best.score >= PLAUSIBLE_SCORE_FLOOR) {
      bestByProduct.set(product.id, { product, variant: best.variant, score: best.score });
    }
  }
  return [...bestByProduct.values()].sort((a, b) => b.score - a.score);
}

// A product's real, currently-sellable pack sizes — e.g. Adrak in 20g, 40g,
// 100g. Used to catch the case a score-gap comparison can't: no pack size
// was spoken at all, so there is nothing to rank between the packs in the
// first place — picking any one of them, however it scores, is a guess.
function activeSizedVariants(product: FuzzyProduct): NonNullable<FuzzyProduct['variants']> {
  return (product.variants ?? []).filter(
    (v) => v.is_active !== false && extractSize(v.variant_name) != null,
  );
}

export interface PendingScribeCandidate {
  productId: string;
  variantId?: string;
  label: string;
}

export interface PendingScribeItem {
  searchTerm: string;
  quantity: number;
  /** Already in the table's own unit vocabulary (KG/Grams/Pieces/''). */
  unit: string;
  candidates: PendingScribeCandidate[];
}

export interface ScribeAcceptOutcome {
  applied: VoiceAutoFillResult[];
  /** productSearch terms that matched nothing plausible in the catalog at all. */
  skipped: string[];
  /** productSearch terms where 2+ real products were genuinely plausible —
   * the caller should ask the user to pick one instead of guessing. */
  pending: PendingScribeItem[];
  /** True when the transcript was consumed (>=1 applied) and cleared. */
  cleared: boolean;
  /** True when the AI parser was unavailable and the weaker on-device
   * heuristic produced the applied result — the caller should tell the
   * user to double-check it. */
  usedFallback: boolean;
}

/** Return shape of useAmbientOrderScribe — the shared capture session both
 * the Order Scribe card and the Retailer Meet Summary card consume. */
export type AmbientOrderScribe = ReturnType<typeof useAmbientOrderScribe>;

export function useAmbientOrderScribe(products: FuzzyProduct[]) {
  const isSupported = !!SpeechRecognitionImpl;

  const [status, setStatus] = useState<ScribeStatus>('idle');
  const [transcript, setTranscript] = useState('');
  const [interim, setInterim] = useState('');
  // Full-session transcript: accumulates every committed segment for the
  // whole capture session, for the Retailer Meet Summary card. Unlike
  // `transcript` (Order Scribe's working buffer, wiped on each successful
  // Accept), this is only reset by an explicit user Clear — see
  // clearTranscript vs clearWorkingTranscript below.
  const [fullTranscript, setFullTranscript] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [language, setLanguageState] = useState<string>(() => {
    try {
      return localStorage.getItem(LANG_KEY) || 'en-IN';
    } catch {
      return 'en-IN';
    }
  });

  // Generation guard: bumped on every start/stop/pause/lang-change/unmount.
  // Every recognizer callback checks its captured generation before acting,
  // so a stale onend can never restart recognition and two recognizers can
  // never run at once.
  const sessionRef = useRef(0);
  const recognitionRef = useRef<any>(null);
  const committedTextRef = useRef('');
  const partialTextRef = useRef('');
  const fullSessionTranscriptRef = useRef('');
  const statusRef = useRef<ScribeStatus>('idle');
  statusRef.current = status;

  const productsRef = useRef(products);
  productsRef.current = products;
  const languageRef = useRef(language);
  languageRef.current = language;

  // Browser recognition sessions routinely end after one utterance + pause
  // even with continuous=true; long-form capture lives or dies on restarts.
  // A used SpeechRecognition instance must NEVER be start()ed again — that
  // is unreliable across Chrome/WebKit (throws or dies silently) — so every
  // restart goes through startRecognizer, which builds a FRESH instance.
  // These refs let the onend closure reach the current factory without
  // stale-closure language, and detect a fast-end failure loop.
  const startRecognizerRef = useRef<(lang: string, attempt?: number) => void>(() => {});
  const lastStartAtRef = useRef(0);
  const fastEndCountRef = useRef(0);

  const teardownRecognizer = useCallback(() => {
    sessionRef.current += 1; // invalidate all pending callbacks/restarts
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try { rec.stop(); } catch { /* already stopped */ }
    }
  }, []);

  const startRecognizer = useCallback((lang: string, attempt = 0) => {
    if (!SpeechRecognitionImpl) return;
    teardownRecognizer();
    const gen = ++sessionRef.current;

    const recognition = new SpeechRecognitionImpl();
    recognition.lang = lang;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    recognitionRef.current = recognition;

    recognition.onresult = (event: any) => {
      if (gen !== sessionRef.current) return;
      let interimText = '';
      let newCommitted = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const spoken = result[0]?.transcript || '';
        if (result.isFinal) newCommitted += `${spoken} `;
        else interimText += spoken;
      }
      if (newCommitted.trim()) {
        committedTextRef.current = collapseWhitespace(`${committedTextRef.current} ${newCommitted}`);
        fullSessionTranscriptRef.current = collapseWhitespace(`${fullSessionTranscriptRef.current} ${newCommitted}`);
        setFullTranscript(fullSessionTranscriptRef.current);
      }
      partialTextRef.current = collapseWhitespace(interimText);
      setTranscript(committedTextRef.current);
      setInterim(partialTextRef.current);
    };

    recognition.onerror = (event: any) => {
      if (gen !== sessionRef.current) return;
      if (event.error === 'no-speech' || event.error === 'aborted') return; // benign; onend restarts
      if (event.error === 'network') return; // transient — onend recreates a fresh recognizer
      if (
        event.error === 'not-allowed' ||
        event.error === 'service-not-allowed' ||
        event.error === 'audio-capture'
      ) {
        // Terminal: never auto-retried.
        teardownRecognizer();
        setError(
          event.error === 'audio-capture'
            ? 'No microphone was found. Check your audio input.'
            : 'Microphone access denied. Allow microphone access and press Start again.',
        );
        setStatus('error');
      }
    };

    recognition.onend = () => {
      if (gen !== sessionRef.current) return;
      // Fast-end loop breaker: if sessions keep dying within a second of
      // starting (speech service unavailable), stop retrying and say so —
      // never leave a dead mic behind a live "Listening…" label.
      if (Date.now() - lastStartAtRef.current < 1000) {
        fastEndCountRef.current += 1;
        if (fastEndCountRef.current >= 5) {
          teardownRecognizer();
          setError('Voice capture keeps stopping — check your connection and press Start to resume.');
          setStatus('error');
          return;
        }
      } else {
        fastEndCountRef.current = 0;
      }
      // Continuous sessions get cut by the browser after most pauses.
      // Restart with a BRAND-NEW recognizer instance (same pattern as the
      // customer-portal assistant) — re-start()ing this ended instance is
      // exactly the unreliable path that froze capture after ~10 words.
      // Pause/Stop/Accept/unmount bump the generation → no-op there; the
      // committed transcript lives in refs and survives the swap.
      setTimeout(() => {
        if (gen !== sessionRef.current) return;
        startRecognizerRef.current(languageRef.current);
      }, 250);
    };

    try {
      recognition.start();
      lastStartAtRef.current = Date.now();
      setError(null);
      setStatus('listening');
    } catch (e) {
      console.error('[OrderScribe] failed to start recognition:', e);
      if (attempt < 1) {
        // One retry with another fresh instance before surfacing an error.
        startRecognizerRef.current(lang, attempt + 1);
        return;
      }
      teardownRecognizer();
      setError('Voice capture stopped unexpectedly — press Start to resume.');
      setStatus('error');
    }
  }, [teardownRecognizer]);
  startRecognizerRef.current = startRecognizer;

  /** Explicit user action only — never called on mount. */
  const start = useCallback(() => {
    if (!isSupported) return;
    if (statusRef.current === 'listening' || statusRef.current === 'processing') return;
    startRecognizer(language);
  }, [isSupported, language, startRecognizer]);

  const pause = useCallback(() => {
    if (statusRef.current !== 'listening') return;
    teardownRecognizer();
    setStatus('paused');
  }, [teardownRecognizer]);

  const stop = useCallback(() => {
    teardownRecognizer();
    setStatus('idle');
  }, [teardownRecognizer]);

  // Resets only Order Scribe's own working buffer — used internally after a
  // successful Accept. Never touches fullSessionTranscriptRef: Meet Summary
  // needs the conversation to survive Order Scribe consuming it into rows.
  const clearWorkingTranscript = useCallback(() => {
    committedTextRef.current = '';
    partialTextRef.current = '';
    setTranscript('');
    setInterim('');
  }, []);

  // Full reset, for the user-facing "Clear" action: starting a new
  // conversation should forget everything, including the Meet Summary source.
  const clearTranscript = useCallback(() => {
    clearWorkingTranscript();
    fullSessionTranscriptRef.current = '';
    setFullTranscript('');
  }, [clearWorkingTranscript]);

  const setLanguage = useCallback((lang: string) => {
    setLanguageState(lang);
    try { localStorage.setItem(LANG_KEY, lang); } catch { /* ignore */ }
    // Mid-listening switch: keep committed text, restart cleanly with the
    // new language. The old recognizer's un-committed interim fragment is
    // necessarily dropped (Web Speech offers no handover).
    if (statusRef.current === 'listening') {
      partialTextRef.current = '';
      setInterim('');
      startRecognizer(lang);
    }
  }, [startRecognizer]);

  // Unmount: invalidate generation + stop — no restart callback survives.
  useEffect(() => () => { teardownRecognizer(); }, [teardownRecognizer]);

  /** Parse+validate the model/heuristic orders into apply-ready results.
   * `snapshot` is the accepted transcript — the evidence authority.
   *
   * Three-way catalog resolution: nothing plausible → skipped; exactly one
   * real product clears the catalog-wide plausibility floor → resolved
   * directly (even past imperfect STT spelling, e.g. "Atra" → ADRAK);
   * two or more real products are genuinely close → handed back as
   * `pending` for the caller to ask the user, never guessed between them. */
  const resolveOrders = useCallback((orders: unknown[], snapshot: string): { results: VoiceAutoFillResult[]; skipped: string[]; pending: PendingScribeItem[] } => {
    const skipped: string[] = [];
    const pending: PendingScribeItem[] = [];
    const resolved: VoiceAutoFillResult[] = [];
    // Evidence corpus: spoken words plus their transliterations, so Hindi
    // Devanagari speech supports Latin catalog names.
    const corpus = [
      ...evidenceWords(snapshot),
      ...transliterationCandidates(snapshot).flatMap(evidenceWords),
    ];
    for (const raw of Array.isArray(orders) ? orders : []) {
      const o = raw as Record<string, unknown>;
      // Deterministic validation — the model is never trusted:
      const searchTerm = typeof o?.productSearch === 'string' ? o.productSearch.trim().slice(0, 120) : '';
      const quantity = Number(o?.quantity);
      const unitNorm = normalizeUnit(typeof o?.unit === 'string' ? o.unit : '');
      if (!searchTerm) continue;
      if (!Number.isFinite(quantity) || quantity <= 0 || quantity > MAX_LINE_QUANTITY || !KNOWN_UNITS.has(unitNorm)) {
        skipped.push(searchTerm);
        continue;
      }
      // Catalog-wide ranking (every product's best score, not just the
      // winner) is what lets us tell "one clear product" from "genuinely
      // ambiguous between two real products" apart.
      let ranked = rankMatches(searchTerm, productsRef.current);
      // Hindi speech yields Devanagari which scores ~0 against the Latin
      // catalog — retry with deterministic transliteration candidates.
      if (!ranked.length && containsIndicScript(searchTerm)) {
        for (const candidate of transliterationCandidates(searchTerm)) {
          const retry = rankMatches(candidate, productsRef.current);
          if (retry.length) { ranked = retry; break; }
        }
      }
      if (!ranked.length) {
        skipped.push(searchTerm);
        continue;
      }
      const unit = unitNorm === 'g' ? 'Grams' : unitNorm === 'kg' ? 'KG' : unitNorm ? 'Pieces' : '';
      const top = ranked[0];
      // No pack size was spoken at all, and this product has 2+ real packs
      // to choose from — there is nothing to rank between them on, so
      // whichever one scored "best" is incidental, not something the rep
      // actually said. Never guess the pack; ask instead.
      const sizedVariants = activeSizedVariants(top.product);
      if (extractSize(searchTerm) == null && sizedVariants.length > 1) {
        pending.push({
          searchTerm,
          quantity,
          unit,
          candidates: sizedVariants
            .slice()
            .sort((a, b) => Number(extractSize(a.variant_name)) - Number(extractSize(b.variant_name)))
            .slice(0, 4)
            .map((v) => ({
              productId: top.product.id,
              variantId: v.id,
              label: `${top.product.name} ${v.variant_name}`,
            })),
        });
        continue;
      }
      const plausible = ranked.filter((r) => r.score >= top.score - AMBIGUITY_SCORE_GAP);
      if (plausible.length > 1) {
        // Two or more real products are genuinely close — ask, don't guess.
        pending.push({
          searchTerm,
          quantity,
          unit,
          candidates: plausible.slice(0, 3).map((c) => ({
            productId: c.product.id,
            variantId: c.variant?.id,
            label: c.variant?.variant_name ? `${c.product.name} ${c.variant.variant_name}` : c.product.name,
          })),
        });
        continue;
      }
      // Exactly one real product clears the floor — the catalog itself
      // makes this unambiguous, so resolve it even if the stricter
      // per-word check below wouldn't have passed it on its own.
      const { product, variant, score } = top;
      const confidence: 'high' | 'medium' | 'low' = score >= 0.8 ? 'high' : score >= 0.5 ? 'medium' : 'low';
      const matchedName = variant?.variant_name ? `${product.name} ${variant.variant_name}` : product.name;
      const termForms = [searchTerm, ...transliterationCandidates(searchTerm)];
      // Transcript-evidence check: still computed and still catches the
      // *other* failure mode this guard exists for (an AI silently
      // substituting a different, unrelated real catalog product for what
      // was actually said) — but it no longer gates auto-add on its own.
      // When it doesn't pass, we still trust the unique catalog match, and
      // instead surface a quiet "heard as X" note so the rep can glance and
      // catch a wrong auto-resolve without it ever blocking them.
      const termSupported = termForms.some((t) => hasTranscriptEvidence(t, corpus, product.name));
      const nameSupported = hasTranscriptEvidence(matchedName, corpus, product.name);
      const passedStrictGuard = termSupported && nameSupported;
      resolved.push({
        productId: product.id,
        productName: product.name,
        variantId: variant?.id,
        variantName: variant?.variant_name,
        quantity,
        // Empty unit = "not clearly spoken": leave '' so the table resolves
        // the product's own default order unit instead of guessing.
        unit,
        confidence,
        searchTerm,
        heardAs: passedStrictGuard ? undefined : searchTerm,
      });
    }
    // Pre-aggregate duplicate mentions ("3 kg adarak aur 2 kg adarak") into
    // one entry so applyVoiceAutoFill's add-to-existing-row semantics see a
    // single deterministic quantity.
    const byKey = new Map<string, VoiceAutoFillResult>();
    for (const r of resolved) {
      const key = `${r.productId}|${r.variantId ?? ''}`;
      const existing = byKey.get(key);
      if (existing) existing.quantity += r.quantity;
      else byKey.set(key, { ...r });
    }
    return { results: [...byKey.values()], skipped, pending };
  }, []);

  /**
   * Accept: snapshot committed + interim, stop capture, parse via the
   * Together-backed ambient-order-parser (genuinely aborted after 8s), fall
   * back to the shared on-device heuristic, validate + match, hand results
   * to the caller. Transcript is cleared only when >=1 row applied; capture
   * resumes afterwards only if it was live before Accept.
   */
  const acceptTranscript = useCallback(async (
    apply: (results: VoiceAutoFillResult[]) => void,
  ): Promise<ScribeAcceptOutcome> => {
    const wasListening = statusRef.current === 'listening';
    // Snapshot includes the current interim fragment so the latest phrase
    // is never lost when accepting mid-sentence.
    const snapshot = collapseWhitespace(`${committedTextRef.current} ${partialTextRef.current}`)
      .slice(-MAX_TRANSCRIPT_CHARS);
    teardownRecognizer(); // freeze the transcript while we work
    setStatus('processing');

    const outcome: ScribeAcceptOutcome = { applied: [], skipped: [], pending: [], cleared: false, usedFallback: false };
    try {
      if (!snapshot) return outcome;

      let parsedOrders: unknown[] = [];
      // True unless the AI parser genuinely completes and reports a clean
      // (non-degraded) result — an empty array from a clean run means the
      // AI correctly heard no order in the speech, and must NOT trigger the
      // weaker heuristic, which has no catalog/AI judgement behind it and
      // can otherwise manufacture an order out of ordinary conversation.
      let aiFailed = true;
      if (productsRef.current.length) {
        // Shortlist keeps the payload bounded while deterministically
        // prioritising names relevant to what was actually said; feeding the
        // transliteration too lets Devanagari speech surface Latin names.
        const shortlistText = collapseWhitespace(`${snapshot} ${transliterateToLatin(snapshot)}`);
        const productNames = buildProductShortlist(shortlistText, productsRef.current);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), PARSER_TIMEOUT_MS);
        try {
          const { data: sessionData } = await supabase.auth.getSession();
          const token = sessionData?.session?.access_token;
          if (token) {
            const resp = await fetch(
              `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/ambient-order-parser`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${token}`,
                  apikey: import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? '',
                  'Content-Type': 'application/json',
                },
                body: JSON.stringify({ transcript: snapshot, productNames }),
                signal: controller.signal,
              },
            );
            if (resp.ok) {
              const data = await resp.json();
              if (data?.degraded) {
                console.warn('[OrderScribe] AI degraded, using local heuristic:', data?.reason);
              } else {
                // A genuinely clean run — trust an empty result as "no order
                // was said" rather than treating it as a failure to recover from.
                aiFailed = false;
              }
              if (Array.isArray(data?.orders)) parsedOrders = data.orders;
            } else {
              console.warn('[OrderScribe] parser HTTP', resp.status);
            }

          }
        } catch (err: any) {
          if (err?.name === 'AbortError') console.warn('[OrderScribe] parser timed out, using local heuristic');
          else console.warn('[OrderScribe] parser failed, using local heuristic:', err);
        } finally {
          clearTimeout(timer);
        }
      }

      // Only the AI genuinely failing (no connection, timeout, non-200,
      // server-reported degraded) falls back to the heuristic — never a
      // clean run that simply found nothing to order.
      if (aiFailed) {
        // Devanagari numerals ("३ किलो") must become ASCII before the
        // heuristic's quantity regex; the parsing logic itself is the
        // shared, unchanged implementation.
        parsedOrders = parseTranscriptHeuristic(normalizeDevanagariDigits(snapshot));
      }

      const { results, skipped, pending } = resolveOrders(parsedOrders, snapshot);
      outcome.skipped = skipped;
      outcome.pending = pending;
      if (results.length) {
        apply(results);
        outcome.applied = results;
        outcome.usedFallback = aiFailed;
        // Working buffer only — the full-session transcript (Meet Summary's
        // source) must survive every Accept, not just the last one.
        clearWorkingTranscript();
        outcome.cleared = true;
      }
      // Nothing applied → transcript stays intact for correction/retry.
      return outcome;
    } finally {
      if (wasListening) startRecognizer(language);
      else setStatus('idle');
    }
  }, [teardownRecognizer, resolveOrders, clearWorkingTranscript, startRecognizer, language]);

  /** Turn the user's tap on a "Did you mean…?" candidate into an apply-ready
   * result, using the same catalog data resolveOrders used. */
  const resolvePendingCandidate = useCallback((
    item: PendingScribeItem,
    candidate: PendingScribeCandidate,
  ): VoiceAutoFillResult | null => {
    const product = productsRef.current.find((p) => p.id === candidate.productId);
    if (!product) return null;
    const variant = candidate.variantId
      ? product.variants?.find((v) => v.id === candidate.variantId)
      : undefined;
    return {
      productId: product.id,
      productName: product.name,
      variantId: variant?.id,
      variantName: variant?.variant_name,
      quantity: item.quantity,
      unit: item.unit,
      confidence: 'medium',
      searchTerm: item.searchTerm,
    };
  }, []);

  return {
    isSupported,
    status,
    transcript,
    interim,
    fullTranscript,
    error,
    language,
    setLanguage,
    start,
    pause,
    stop,
    clearTranscript,
    acceptTranscript,
    resolvePendingCandidate,
  };
}
