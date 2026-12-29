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
        
        # -> Open the sign-in page using the visible Login button.
        # Login button
        elem = page.get_by_role("button", name="Login")
        await elem.click(timeout=10000)
        
        # -> Enter the provided email and password, then submit the “Sign In as User” form once.
        # Enter your email email field
        elem = page.get_by_role("textbox", name="Email Address")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill(os.environ["QA_TEST_EMAIL"])
        
        # -> Enter the provided email and password, then submit the “Sign In as User” form once.
        # Enter your password password field
        elem = page.get_by_role("textbox", name="Enter your password")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill(os.environ["QA_TEST_PASSWORD"])
        
        # -> Enter the provided email and password, then submit the “Sign In as User” form once.
        # Sign In as User button
        elem = page.get_by_role("button", name="Sign In as User")
        await elem.click(timeout=10000)
        
        # -> Open the “All Pending Payments” page and check whether a first retailer payment entry is available.
        await page.goto(BASE_URL + "/pending-payments-all")
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
        
        # -> Dismiss the connector notification so the first retailer’s “Collect payment” button is unobstructed.
        # Close button
        elem = page.get_by_role("button", name="Close")
        await elem.click(timeout=10000)
        
        # -> Open the payment window using the first retailer’s “Collect payment” button.
        # Collect payment button
        elem = page.locator(".inline-flex").first
        await elem.click(timeout=10000)
        
        # -> Click “Cancel” in the payment window and verify that the window closes without recording a payment.
        # Cancel button
        elem = page.get_by_role("button", name="Cancel")
        await elem.click(timeout=10000)
        
        # --> Assertions to verify final state
        
        # --> The payment window is closed, returning to the pending payments list.
        await page.locator(".grid > div").first.nth(0).scroll_into_view_if_needed()
        # Assert-outcome: not verified — the export-time check could not be evaluated
        # Assert: The pending payments list is visible after the payment window closes.
        await expect(page.locator(".grid > div").first.nth(0)).to_be_visible(timeout=15000), "The pending payments list is visible after the payment window closes."
        await asyncio.sleep(5)

    finally:
        if context:
            await context.close()
        if browser:
            await browser.close()
        if pw:
            await pw.stop()

asyncio.run(run_test())
    