import { describe, expect, it } from "vitest";
import { emptySearchForm, fmtMoney, fmtPct, formToPayload, keywordsToText, parseKeywordLines, payloadToForm } from "../pages/communication/google-ads/form";
import { validateSearchPayload } from "../../supabase/functions/_shared/google-ads-search";

describe("Google Ads form helpers", () => {
  it("reads Google's keyword notation", () => {
    expect(parseKeywordLines('spice powder\n"buy masala"\n[garam masala]\n\n  ')).toEqual([
      { text: "spice powder", match_type: "BROAD" }, { text: "buy masala", match_type: "PHRASE" }, { text: "garam masala", match_type: "EXACT" },
    ]);
  });
  it("writes keywords back the way they were typed", () => {
    const list = parseKeywordLines('spice powder\n"buy masala"\n[garam masala]');
    expect(parseKeywordLines(keywordsToText(list))).toEqual(list);
  });
  it("an untouched form is not valid and the form round-trips through the draft payload", () => {
    expect(validateSearchPayload(formToPayload(emptySearchForm()), { maxDailyBudget: 500 }).valid).toBe(false);
    const form = { ...emptySearchForm(), name: "Test", daily_budget: "250", max_cpc: "12.5", keywordsText: "[tea]", headlines: ["a", "b", "c"], locations: [{ id: "1", name: "X" }] };
    const back = payloadToForm(formToPayload(form));
    expect(back).toMatchObject({ name: "Test", daily_budget: "250", max_cpc: "12.5", keywordsText: "[tea]", headlines: ["a", "b", "c"] });
  });
  it("formats money and percentages, and shows a dash when a number is not available", () => {
    expect(fmtMoney(31377.2, "INR")).toContain("31,377.20");
    expect(fmtMoney(null, "INR")).toBe("—");
    expect(fmtPct(0.0523)).toBe("5.23%");
    expect(fmtPct(undefined)).toBe("—");
  });
});
