// Where Playwright's agents (planner, generator, healer) start from when the QA Console
// runs them: a signed-in sales rep on the local test database. Without this file
// Playwright would write a default one of its own, without the project's helpers.
import { expect, signIn, test } from "./fixtures";

test.describe("seed", () => {
  test("a signed-in sales rep", async ({ page }) => {
    await signIn(page, "rep");
    await expect(page.getByRole("button", { name: /sign in as user/i })).toHaveCount(0);
  });
});
