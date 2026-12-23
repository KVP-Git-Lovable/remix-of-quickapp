import { db, user } from "../e2e/fixtures";
import { APP, closeApp, expect, expectText, network, openApp, openPage, SERVER, signIn, test } from "./fixtures";

// The Android app in an emulator, against the local test backend.
test.describe.configure({ mode: "serial" });

test.describe("the Android app", () => {
  test("it opens the app from the test server, not the published one", async ({ device }) => {
    await device.shell(`pm clear ${APP}`);
    const page = await openApp(device);
    expect(page.url().startsWith(SERVER)).toBe(true);
    await page.goto(`${SERVER}/auth`);
    await expect(page.getByRole("button", { name: /sign in as user/i })).toBeVisible();
  });

  test("a sign-in survives closing the app (what the app keeps on the device)", async ({ device }) => {
    let page = await openApp(device);
    // What the app itself says about the network (its console notes start with a signal sign).
    const notes: string[] = [];
    page.on("console", (message) => {
      if (/📶|slow|offline/i.test(message.text())) notes.push(message.text().slice(0, 120));
    });
    await signIn(page, "rep");
    // Signed in and working: the rep's own list is there.
    await openPage(page, "/my-retailers");
    await expectText(page, "E2E Retailer Alpha", notes);
    const kept = await page.evaluate(() => Object.keys(localStorage).filter((key) => /auth-token|supabase/i.test(key)).length);
    expect(kept, "the sign-in is written to the device's storage").toBeGreaterThan(0);
    // A person closes the app a moment later, not in the same instant.
    await page.waitForTimeout(8000);

    await closeApp(device);
    page = await openApp(device);
    await page.goto(`${SERVER}/my-retailers`);
    await page.waitForTimeout(10_000);
    const state = await page.evaluate(() => ({
      path: location.pathname,
      stored: Object.keys(localStorage).filter((key) => /auth-token|supabase/i.test(key)).length,
      signInForm: !!document.querySelector('input[type="password"]'),
    }));
    // Still signed in: not sent to the sign-in page, and the stored sign-in is still there.
    expect(state, "after closing and opening the app").toEqual({ path: "/my-retailers", stored: kept, signInForm: false });
    await expect(page.getByText("E2E Retailer Alpha").first()).toBeVisible({ timeout: 90_000 });
  });

  test("an order made without a network is stored exactly once when the network is back", async ({ device }) => {
    const page = await openApp(device);
    await openPage(page, "/my-retailers");
    await page.getByText("E2E Retailer Gamma").first().click();
    await page.getByRole("dialog").locator("button:has(svg.lucide-shopping-cart)").first().click();
    await expect(page.getByText("Phone Order Entry")).toBeVisible();
    await page.getByText("Select...", { exact: true }).first().click();
    await page.getByRole("option", { name: /E2E Soap 100g/ }).first().click();
    await page.locator('input[type="number"]:visible').first().fill("4");
    await page.getByRole("button", { name: "Preview Order" }).click();
    await expect(page.getByRole("button", { name: "Submit Order" })).toBeVisible();
    await page.getByRole("button", { name: "Full Credit" }).click();

    const ordersOfGamma = async () => {
      const [retailer] = await db<{ id: string }>("retailers?name=eq.E2E%20Retailer%20Gamma&select=id");
      return db<{ total_amount: number; user_id: string }>(`orders?retailer_id=eq.${retailer.id}&select=total_amount,user_id`);
    };
    const before = (await ordersOfGamma()).length;

    await network(device, false);
    await page.waitForFunction(() => navigator.onLine === false, undefined, { timeout: 60_000 });
    await page.getByRole("button", { name: "Submit Order" }).click();
    await page.waitForTimeout(6000);
    expect((await ordersOfGamma()).length).toBe(before);

    await network(device, true);
    await expect.poll(async () => (await ordersOfGamma()).length, { timeout: 150_000, intervals: [3000] }).toBe(before + 1);
    await page.waitForTimeout(15_000);
    const orders = await ordersOfGamma();
    expect(orders.length).toBe(before + 1);
    expect(orders.map((o) => [Number(o.total_amount), o.user_id])).toContainEqual([140, user("rep").id]);
  });

  test("the order is still there after the app was closed and opened again", async ({ device }) => {
    await closeApp(device);
    const page = await openApp(device);
    await openPage(page, "/my-retailers");
    await expect(page.getByText("E2E Retailer Gamma").first()).toBeVisible({ timeout: 90_000 });
    const [retailer] = await db<{ id: string; pending_amount: number }>("retailers?name=eq.E2E%20Retailer%20Gamma&select=id,pending_amount");
    expect(Number(retailer.pending_amount)).toBeGreaterThanOrEqual(140);
  });
});
