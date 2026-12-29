import { expect, signIn, test } from "./fixtures";

// My Retailers on a new device (nothing stored yet) with a bad connection.
// The page gives the server 8 seconds and then shows what the device has
// stored; with nothing stored it used to say "This user has no retailers
// assigned yet", which is wrong for a rep who has retailers.
test.describe("my retailers on a slow or failing connection", () => {
  test("a slow answer is waited for: the retailers appear, never 'no retailers assigned'", async ({ page }) => {
    await signIn(page, "rep");
    // Every request for retailers takes longer than the page's time limit.
    await page.route("**/rest/v1/retailers*", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 9500));
      await route.continue();
    });
    await page.goto("/my-retailers");
    let wronglyEmpty = false;
    const watch = setInterval(async () => {
      wronglyEmpty ||= await page.getByText("This user has no retailers assigned yet.").first().isVisible().catch(() => false);
    }, 500);
    await expect(page.getByText("E2E Retailer Alpha").first()).toBeVisible({ timeout: 60_000 });
    clearInterval(watch);
    expect(wronglyEmpty, "the page said the rep has no retailers while it was still loading").toBe(false);
  });

  test("a failed load says so and offers another try, which then works", async ({ page }) => {
    await signIn(page, "rep");
    let failing = true;
    await page.route("**/rest/v1/retailers*", (route) => (failing ? route.abort("connectionfailed") : route.continue()));
    await page.goto("/my-retailers");
    await expect(page.getByText("Could not load your retailers").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("This user has no retailers assigned yet.")).toHaveCount(0);

    failing = false;
    await page.getByRole("button", { name: "Try again" }).first().click();
    await expect(page.getByText("E2E Retailer Alpha").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Could not load your retailers")).toHaveCount(0);
  });
});
