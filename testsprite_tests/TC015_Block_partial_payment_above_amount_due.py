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
        
        # -> Open the sign-in page using the visible Login control.
        # Login button
        elem = page.get_by_role("button", name="Login")
        await elem.click(timeout=10000)
        
        # -> Enter the provided account credentials and submit the “Sign In as User” form once.
        # Enter your email email field
        elem = page.get_by_role("textbox", name="Email Address")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill(os.environ["QA_TEST_EMAIL"])
        
        # -> Enter the provided account credentials and submit the “Sign In as User” form once.
        # Enter your password password field
        elem = page.get_by_role("textbox", name="Enter your password")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill(os.environ["QA_TEST_PASSWORD"])
        
        # -> Enter the provided account credentials and submit the “Sign In as User” form once.
        # Sign In as User button
        elem = page.get_by_role("button", name="Sign In as User")
        await elem.click(timeout=10000)
        
        # -> Dismiss the connector notification, then use the visible navigation to open All Pending Payments.
        # Close button
        elem = page.get_by_role("button", name="Close")
        await elem.click(timeout=10000)
        
        # -> Open the dashboard navigation menu and locate All Pending Payments.
        # button
        elem = page.get_by_role("navigation").get_by_role("button").filter(has_text=re.compile(r"^$"))
        await elem.click(timeout=10000)
        
        # -> Open the All Pending Payments page and wait for its first retailer card to load.
        await page.goto(BASE_URL + "/pending-payments-all")
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
        
        # -> Open the payment window using the first retailer card’s “Collect payment” button.
        # Collect payment button
        elem = page.locator(".inline-flex").first
        await elem.click(timeout=10000)
        
        # -> Enter a partial payment amount greater than the displayed pending amount and check the dialog state.
        # Enter amount number field
        elem = page.get_by_role("spinbutton", name="Partial Payment Amount")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("49903")
        
        # -> Submit the partial payment and verify that the pending-amount limit validation message appears.
        # Mark Partial Payment button
        elem = page.get_by_role("button", name="Mark Partial Payment")
        await elem.click(timeout=10000)
        
        # --> Assertions to verify final state
        
        # --> Submitting a partial payment above the pending amount displays a payment-limit validation error.
        # Assert-outcome: not verified — the export-time check could not be evaluated
        # Assert: The payment-limit validation message is visible.
        await expect(page.locator("xpath=/html/body/div[1]/section/ol/li").nth(0)).to_contain_text("Payment amount cannot exceed pending amount", timeout=15000), "The payment-limit validation message is visible."
        await asyncio.sleep(5)

    finally:
        if context:
            await context.close()
        if browser:
            await browser.close()
        if pw:
            await pw.stop()

asyncio.run(run_test())
    