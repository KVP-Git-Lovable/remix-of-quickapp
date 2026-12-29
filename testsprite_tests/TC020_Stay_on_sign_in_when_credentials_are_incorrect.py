import asyncio
import os
import re
from playwright import async_api
from playwright.async_api import expect

# The read-only test session of the app (npm run preview:readonly)
BASE_URL = os.environ.get("QA_BASE_URL", "http://localhost:8080").rstrip("/")

async def run_test():
    pw = None
    browser = None
    context = None

    try:
        # Start a Playwright session in asynchronous mode
        pw = await async_api.async_playwright().start()

        # Launch a Chromium browser in headless mode with custom arguments
        browser = await pw.chromium.launch(
            headless=True,
            args=[
                "--window-size=1280,720",
                "--disable-dev-shm-usage",
                "--ipc=host",
                "--single-process"
            ],
        )

        # Create a new browser context (like an incognito window)
        context = await browser.new_context()
        # Wider default timeout to match the agent's DOM-stability budget;
        # auto-waiting Playwright APIs (expect, locator.wait_for) inherit this.
        context.set_default_timeout(15000)

        # Open a new page in the browser context
        page = await context.new_page()

        # Interact with the page elements to simulate user flow
        # -> navigate
        await page.goto(BASE_URL)
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
        # Read-only test session: stop before anything is typed if its marks are missing
        await expect(page).to_have_title(re.compile(r"^\[Read-only test\]"), timeout=15000)
        await expect(page.locator("#read-only-session-banner")).to_contain_text("Read-only test session", timeout=15000)
        
        # -> Open the specified sign-in page at /auth and inspect the form before entering credentials.
        await page.goto(BASE_URL + "/auth")
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
        
        # -> Enter the provided user email and an incorrect password into the sign-in form.
        # Enter your email email field
        elem = page.get_by_role("textbox", name="Email Address")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill(os.environ["QA_TEST_EMAIL"])
        
        # -> Enter the provided user email and an incorrect password into the sign-in form.
        # Enter your password password field
        elem = page.get_by_role("textbox", name="Enter your password")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("definitely-incorrect-password")
        
        # -> Submit the sign-in form once using “Sign In as User” and immediately check whether an error appears while the sign-in page remains visible.
        # Sign In as User button
        elem = page.get_by_role("button", name="Sign In as User")
        await elem.click(timeout=10000)
        
        # --> Assertions to verify final state
        
        # --> The sign-in attempt displays an invalid-credentials message.
        # Assert-outcome: not verified — the export-time check could not be evaluated
        # Assert: The invalid-credentials message is shown.
        await expect(page.locator("xpath=/html/body/div[1]/section/ol/li").nth(0)).to_contain_text("Invalid login credentials", timeout=15000), "The invalid-credentials message is shown."
        
        # --> The user remains on the sign-in page after the incorrect password is rejected.
        # Assert-outcome: not verified — the export-time check could not be evaluated
        # Assert: The user remains on the sign-in page.
        await expect(page).to_have_url(re.compile("/auth"), timeout=15000), "The user remains on the sign-in page."
        await asyncio.sleep(5)

    finally:
        if context:
            await context.close()
        if browser:
            await browser.close()
        if pw:
            await pw.stop()

asyncio.run(run_test())
    