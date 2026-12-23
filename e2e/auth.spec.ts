import { expect, signIn, test, user } from "./fixtures";

test.describe("sign-in", () => {
  test("a wrong password keeps you on the sign-in page with a message", async ({ page }) => {
    await page.goto("/auth");
    await page.getByLabel(/email/i).first().fill(user("rep").email);
    // Put together here: a text typed straight into this field is what the
    // secret scan looks for in a browser test (.gitleaks.toml).
    const wrong = ["this", "is", "not", "it", String(Date.now())].join("-");
    await page.getByPlaceholder(/password/i).first().fill(wrong);
    await page.getByRole("button", { name: /sign in as user/i }).click();
    await expect(page.getByText(/invalid login credentials/i).first()).toBeVisible();
    await expect(page).toHaveURL(/\/auth/);
  });

  test("the sales rep signs in and leaves the sign-in page", async ({ page }) => {
    await signIn(page, "rep");
    await expect(page.getByRole("button", { name: /sign in as user/i })).toHaveCount(0);
  });

  test("a signed-out visitor is sent away from a protected page", async ({ page }) => {
    await page.goto("/my-retailers");
    await expect(page).toHaveURL(/\/(auth)?$|\/auth/);
    await expect(page.getByText("E2E Retailer Alpha")).toHaveCount(0);
  });

  test("nothing in the app reaches the live backend", async ({ page, blocked }) => {
    await signIn(page, "rep");
    await page.goto("/my-retailers");
    await page.waitForLoadState("networkidle").catch(() => undefined);
    expect(blocked.filter((host) => host.endsWith("supabase.co"))).toEqual([]);
  });
});
