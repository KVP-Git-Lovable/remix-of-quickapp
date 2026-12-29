import type { Page } from "@playwright/test";
import { db, expect, signIn, test, user } from "./fixtures";

/** Picks an option of one of the form's drop-downs, found by the text it shows before a choice. */
async function choose(page: Page, placeholder: string, option: string | RegExp) {
  await page.getByRole("combobox").filter({ hasText: placeholder }).first().click();
  await page.getByRole("option", { name: option }).first().click();
}

// Real saves, in the local test database only (supabase/tests/e2e/).
test.describe("adding a retailer", () => {
  test("required fields are checked before anything is saved", async ({ page }) => {
    await signIn(page, "rep");
    await page.goto("/add-retailer");
    await page.getByRole("button", { name: /^save$/i }).click();
    await expect(page.getByText(/missing (information|required fields)/i).first()).toBeVisible();
    expect(await db("retailers?name=eq.E2E%20New%20Shop&select=id")).toEqual([]);
  });

  test("a new retailer is saved with its owner, beat, distributor and location", async ({ page }) => {
    await signIn(page, "rep");
    await page.goto("/add-retailer");
    await page.locator("#name").fill("E2E New Shop");
    await page.locator("#phone").fill("9000000299");
    await page.locator("#address").fill("9 Invented Lane, Test Town");
    await page.locator("#latitude").fill("12.9716");
    await page.locator("#longitude").fill("77.5946");
    await choose(page, "Select type", "Kirana store");
    await choose(page, "Select category", "Category A");
    await choose(page, "Select a beat", /E2E Beat One/);
    // The rep's own distributor is filled in by the form.
    await expect(page.getByRole("combobox").filter({ hasText: "E2E Test Distributor" }).first()).toBeVisible();
    await page.getByRole("button", { name: /^save$/i }).click();

    await expect
      .poll(async () => db<Record<string, unknown>>("retailers?name=eq.E2E%20New%20Shop&select=user_id,beat_id,phone,address,latitude,longitude,distributors(name)"), { timeout: 30_000 })
      .toEqual([
        {
          user_id: user("rep").id,
          beat_id: "e2e-beat-1",
          phone: "9000000299",
          address: "9 Invented Lane, Test Town",
          latitude: 12.9716,
          longitude: 77.5946,
          distributors: { name: "E2E Test Distributor" },
        },
      ]);

    // It shows up in the rep's own list.
    await page.goto("/my-retailers");
    await expect(page.getByText("E2E New Shop").first()).toBeVisible();
  });
});
