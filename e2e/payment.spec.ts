import { db, expect, signIn, test, user } from "./fixtures";

// Real saves, in the local test database only (supabase/tests/e2e/).
test.describe("collecting a payment", () => {
  test("a full payment is stored once and clears the outstanding amount", async ({ page }) => {
    await signIn(page, "rep");
    await page.goto("/pending-payments-all");
    await expect(page.getByText("E2E Retailer Beta").first()).toBeVisible();
    await expect(page.getByText("₹1,500.00").first()).toBeVisible();

    await page.getByRole("button", { name: /collect payment/i }).first().click();
    await page.getByRole("button", { name: /received full payment/i }).click();

    // The database has exactly one payment of 1500 for that retailer, by this rep.
    await expect
      .poll(async () => {
        const [retailer] = await db<{ id: string; pending_amount: number }>("retailers?name=eq.E2E%20Retailer%20Beta&select=id,pending_amount");
        const payments = await db<{ amount: number; collected_by_user_id: string }>(
          `retailer_payment_collections?retailer_id=eq.${retailer.id}&select=amount,collected_by_user_id`,
        );
        return { payments: payments.map((p) => [Number(p.amount), p.collected_by_user_id]), pending: Number(retailer.pending_amount) };
      }, { timeout: 30_000 })
      .toEqual({ payments: [[1500, user("rep").id]], pending: 0 });

    // And the retailer is gone from the pending payments list.
    await page.goto("/pending-payments-all");
    await expect(page.getByText("E2E Retailer Beta")).toHaveCount(0);
  });
});
