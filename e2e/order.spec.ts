import type { Page } from "@playwright/test";
import { db, expect, signIn, test, user } from "./fixtures";

type Order = { id: string; total_amount: number; user_id: string; is_credit_order: boolean; status: string };

async function ordersOf(retailerName: string) {
  const [retailer] = await db<{ id: string; pending_amount: number }>(`retailers?name=eq.${encodeURIComponent(retailerName)}&select=id,pending_amount`);
  const orders = await db<Order>(`orders?retailer_id=eq.${retailer.id}&select=id,total_amount,user_id,is_credit_order,status`);
  const items = orders.length
    ? await db<{ product_name: string; quantity: number; rate: number; total: number }>(
        `order_items?order_id=in.(${orders.map((o) => o.id).join(",")})&select=product_name,quantity,rate,total`,
      )
    : [];
  return { retailer, orders, items };
}

/** A phone order for a retailer of the rep: one product, a quantity, up to the cart. */
async function fillCart(page: Page, retailerName: string, product: RegExp, quantity: string) {
  await page.goto("/my-retailers");
  await page.getByText(retailerName).first().click();
  await page.getByRole("dialog").locator("button:has(svg.lucide-shopping-cart)").first().click();
  await expect(page.getByText("Phone Order Entry")).toBeVisible();
  await page.getByText("Select...", { exact: true }).first().click();
  await page.getByRole("option", { name: product }).first().click();
  await page.locator('input[type="number"]:visible').first().fill(quantity);
  await page.getByRole("button", { name: "Preview Order" }).click();
  await expect(page).toHaveURL(/\/cart/);
  await expect(page.getByRole("button", { name: "Submit Order" })).toBeVisible();
}

// Real saves, in the local test database only (supabase/tests/e2e/).
test.describe("placing an order", () => {
  test("a credit order is stored once, with its line and total, and raises the outstanding amount", async ({ page }) => {
    await signIn(page, "rep");
    await fillCart(page, "E2E Retailer Alpha", /E2E Tea 250g/, "2");
    await expect(page.getByText("₹240.00").first()).toBeVisible();
    await page.getByRole("button", { name: "Full Credit" }).click();
    await page.getByRole("button", { name: "Submit Order" }).click();

    await expect
      .poll(async () => {
        const { orders, items, retailer } = await ordersOf("E2E Retailer Alpha");
        return {
          orders: orders.map((o) => [Number(o.total_amount), o.user_id, o.is_credit_order]),
          items: items.map((i) => [i.product_name, Number(i.quantity), Number(i.rate), Number(i.total)]),
          pending: Number(retailer.pending_amount),
        };
      }, { timeout: 45_000 })
      .toEqual({ orders: [[240, user("rep").id, true]], items: [["E2E Tea 250g", 2, 120, 240]], pending: 240 });
  });

  test("an order made without a connection is stored exactly once after reconnecting", async ({ page, context }) => {
    await signIn(page, "rep");
    await fillCart(page, "E2E Retailer Gamma", /E2E Soap 100g/, "3");
    await page.getByRole("button", { name: "Full Credit" }).click();

    await context.setOffline(true);
    await page.getByRole("button", { name: "Submit Order" }).click();
    // Give the app time to try; nothing can have reached the database.
    await page.waitForTimeout(5000);
    expect((await ordersOf("E2E Retailer Gamma")).orders).toEqual([]);

    await context.setOffline(false);
    await expect
      .poll(async () => (await ordersOf("E2E Retailer Gamma")).orders.length, { timeout: 90_000, intervals: [2000] })
      .toBe(1);
    // The sync may run again (timers, focus, a second "online" signal): still one order, one line.
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.waitForTimeout(12_000);
    const { orders, items } = await ordersOf("E2E Retailer Gamma");
    expect(orders.map((o) => [Number(o.total_amount), o.user_id])).toEqual([[105, user("rep").id]]);
    expect(items.map((i) => [i.product_name, Number(i.quantity)])).toEqual([["E2E Soap 100g", 3]]);
  });
});
