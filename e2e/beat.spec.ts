import { db, expect, signIn, test, user } from "./fixtures";

// Real saves, in the local test database only (supabase/tests/e2e/).
test.describe("creating a beat", () => {
  test("a beat needs a name", async ({ page }) => {
    await signIn(page, "rep");
    await page.goto("/my-beats");
    await page.getByRole("button", { name: "Create New Beat" }).click();
    // Without a name the form cannot be sent.
    await expect(page.getByRole("dialog").getByRole("button", { name: /^Create Beat/ })).toBeDisabled();
    await page.getByRole("dialog").getByLabel(/beat name/i).fill("   ");
    await expect(page.getByRole("dialog").getByRole("button", { name: /^Create Beat/ })).toBeDisabled();
  });

  test("a new beat is stored for the rep who made it and shows in their list", async ({ page }) => {
    await signIn(page, "rep");
    await page.goto("/my-beats");
    await page.getByRole("button", { name: "Create New Beat" }).click();
    await page.getByRole("dialog").getByLabel(/beat name/i).fill("E2E Beat Two");
    await page.getByRole("dialog").getByRole("button", { name: /^Create Beat/ }).click();

    await expect
      .poll(async () => db<Record<string, unknown>>("beats?beat_name=eq.E2E%20Beat%20Two&select=created_by,owner_id,user_id,is_active"), { timeout: 30_000 })
      .toEqual([{ created_by: user("rep").id, owner_id: user("rep").id, user_id: user("rep").id, is_active: true }]);

    await page.goto("/my-beats");
    await expect(page.getByText("E2E Beat Two").first()).toBeVisible();
  });
});
