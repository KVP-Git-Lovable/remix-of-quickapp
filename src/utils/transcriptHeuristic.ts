// Local, on-device fallback parser for spoken order transcripts.
// Extracted VERBATIM from useVoiceOrderAssistant's inline fallback so the
// customer-portal voice assistant and the Order Scribe card share one
// implementation — no transcript leaves the device on this path.

export interface HeuristicOrder {
  productSearch: string;
  quantity: number;
  unit: string;
}

export function parseTranscriptHeuristic(normalizedText: string): HeuristicOrder[] {
  const parsedOrders: HeuristicOrder[] = [];
  // Simple heuristic: split by commas or common conjunctions
  const segments = normalizedText.split(/,|aur |and /i).map(s => s.trim()).filter(Boolean);
  for (const segment of segments) {
    // Extract trailing number as quantity. With no number spoken at all,
    // this is a deterministic on-device fallback with no catalog/AI
    // judgement behind it — guessing "1 kg of whatever this sounds like"
    // on plain conversation (e.g. a greeting) can fuzzy-match a real
    // product by accident. No number → not an order line, skip it.
    const qtyMatch = segment.match(/(\d+)\s*(kg|kilo|pieces?|packet|packets?)?\s*$/i);
    if (!qtyMatch) continue;
    const quantity = parseInt(qtyMatch[1]);
    const searchPart = segment.slice(0, qtyMatch.index).trim();
    if (searchPart) {
      parsedOrders.push({ productSearch: searchPart, quantity, unit: qtyMatch[2] || 'kg' });
    }
  }
  return parsedOrders;
}
