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
        
        # -> Open the sign-in page and inspect its form before entering the test account credentials.
        await page.goto(BASE_URL + "/auth")
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
        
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
        
        # -> Open My Beats with its new-beat form and inspect the visible fields.
        await page.goto(BASE_URL + "/my-beats?openCreateModal=true")
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
        
        # -> Enter a beat name and inspect the retailer selection controls in the Create New Beat form.
        # Enter beat name text field
        elem = page.get_by_role("textbox", name="Beat Name")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("QA Readonly Beat")
        
        # -> Enter a beat name and inspect the retailer selection controls in the Create New Beat form.
        await page.mouse.wheel(0, 300)
        
        # -> Expand “Select Retailers” and choose one or more available retailers for the new beat.
        # Select Retailers Choose retailers to include in...
        elem = page.get_by_text("Select RetailersChoose")
        await elem.click(timeout=10000)
        
        # --> Assertions to verify final state
        
        # --> The new-beat form should have at least one retailer selected before the save is tested.
        # Assert-outcome: not verified — the export-time check could not be evaluated
        # Assert: Expected the retailer selector to show at least one selected retailer before saving.
        await expect(page.get_by_label("Create New Beat").nth(0)).to_contain_text("1 selected", timeout=15000), "Expected the retailer selector to show at least one selected retailer before saving."
        
        # --> Test blocked by environment/access constraints during agent run
        # Reason: TEST BLOCKED The beat creation test could not be completed because the account has no retailers available to select. The form could not be submitted with the required retailer selection, so the read-only save handling and held-back counter could not be checked. Observations: - The new-beat form contains the name “QA Readonly Beat.” - The retailer selector says, “No retailers found. Please add s...
        raise AssertionError("Test blocked during agent run: " + "TEST BLOCKED The beat creation test could not be completed because the account has no retailers available to select. The form could not be submitted with the required retailer selection, so the read-only save handling and held-back counter could not be checked. Observations: - The new-beat form contains the name \u201cQA Readonly Beat.\u201d - The retailer selector says, \u201cNo retailers found. Please add s..." + " — the exported script cannot reproduce a PASS in this environment.")
        await asyncio.sleep(5)

    finally:
        if context:
            await context.close()
        if browser:
            await browser.close()
        if pw:
            await pw.stop()

asyncio.run(run_test())
    