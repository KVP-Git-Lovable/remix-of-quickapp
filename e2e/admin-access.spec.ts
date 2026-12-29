import { expect, signIn, test } from "./fixtures";

// The Tally Connector page (/admin/connectors) is for system administrators
// only: it pairs the Windows connector and shows the sync queue.
test.describe("who gets the Tally Connector page", () => {
  test("a sales rep is sent back to the dashboard", async ({ page }) => {
    await signIn(page, "rep");
    await page.goto("/admin/connectors");
    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText("Local TallyPrime connection")).toHaveCount(0);
  });

  test("an administrator who is not a system administrator is told so and sees no control", async ({ page }) => {
    await signIn(page, "admin");
    await page.goto("/admin/connectors");
    await expect(page.getByText("System administrator access required").first()).toBeVisible();
    await expect(page.getByText("Local TallyPrime connection")).toHaveCount(0);
  });

  test("a system administrator gets the page", async ({ page }) => {
    await signIn(page, "sysadmin");
    await page.goto("/admin/connectors");
    await expect(page.getByText("Local TallyPrime connection").first()).toBeVisible();
    await expect(page.getByText("System administrator access required")).toHaveCount(0);
  });
});
