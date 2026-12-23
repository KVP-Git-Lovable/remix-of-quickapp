import { db, expect, signIn, test, user } from "./fixtures";

// Two sales reps with the same permissions and their own records: each sees
// only their own, on the screens and through the app's own requests.
test.describe("each rep sees only their own records", () => {
  test("the first rep sees their three retailers and not the other rep's", async ({ page }) => {
    await signIn(page, "rep");
    await page.goto("/my-retailers");
    await expect(page.getByText("E2E Retailer Alpha").first()).toBeVisible();
    await expect(page.getByText("E2E Other Rep Shop")).toHaveCount(0);
    await page.goto("/my-beats");
    await expect(page.getByText("E2E Beat One").first()).toBeVisible();
    await expect(page.getByText("E2E Other Beat")).toHaveCount(0);
    await page.goto("/pending-payments-all");
    await expect(page.getByText("E2E Retailer Beta").first()).toBeVisible();
    await expect(page.getByText("E2E Other Rep Shop")).toHaveCount(0);
  });

  test("the second rep sees only their own retailer, beat and outstanding payment", async ({ page }) => {
    await signIn(page, "rep2");
    await page.goto("/my-retailers");
    await expect(page.getByText("E2E Other Rep Shop").first()).toBeVisible();
    await expect(page.getByText(/E2E Retailer (Alpha|Beta|Gamma)/)).toHaveCount(0);
    await page.goto("/my-beats");
    await expect(page.getByText("E2E Other Beat").first()).toBeVisible();
    await expect(page.getByText("E2E Beat One")).toHaveCount(0);
    await page.goto("/pending-payments-all");
    await expect(page.getByText("E2E Other Rep Shop").first()).toBeVisible();
    await expect(page.getByText("E2E Retailer Beta")).toHaveCount(0);
  });

  test("the database refuses the second rep the first rep's retailers when asked directly", async ({ page }) => {
    await signIn(page, "rep2");
    // The same request the app makes, with the signed-in rep's own session, but for every retailer.
    const names = await page.evaluate(async ({ api, anon }) => {
      const session = Object.keys(localStorage)
        .map((key) => { try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; } })
        .find((value) => value && typeof value === "object" && typeof value.access_token === "string");
      const response = await fetch(`${api}/rest/v1/retailers?select=name`, {
        headers: { Authorization: `Bearer ${session.access_token}`, apikey: anon },
      });
      return { status: response.status, names: response.ok ? ((await response.json()) as { name: string }[]).map((r) => r.name) : [] };
    }, { api: process.env.E2E_API_URL!, anon: process.env.E2E_ANON_KEY! });
    expect(names.status).toBe(200);
    expect(names.names).toEqual(["E2E Other Rep Shop"]);
    // The records are there: the service key sees all of them.
    expect((await db("retailers?select=name")).length).toBeGreaterThanOrEqual(4);
    expect(user("rep2").id).not.toBe(user("rep").id);
  });
});
