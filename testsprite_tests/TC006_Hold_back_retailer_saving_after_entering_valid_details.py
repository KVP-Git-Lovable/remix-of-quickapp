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
        
        # -> Open the specified sign-in page and inspect the sign-in form and read-only session status.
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
        
        # -> Open the Add Retailer page on the same site and check whether its form is available.
        await page.goto(BASE_URL + "/add-retailer")
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
        
        # -> Enter test retailer details and the specified latitude and longitude in the Add Retailer form.
        # Enter retailer name text field
        elem = page.get_by_test_id("retailer-name-input")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("QA Read-only Test Retailer")
        
        # -> Enter test retailer details and the specified latitude and longitude in the Add Retailer form.
        # Enter phone number tel field
        elem = page.get_by_test_id("retailer-phone-input")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("9000000000")
        
        # -> Enter test retailer details and the specified latitude and longitude in the Add Retailer form.
        # Enter complete address text area
        elem = page.get_by_test_id("retailer-address-input")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("123 Test Street, Bengaluru")
        
        # -> Enter test retailer details and the specified latitude and longitude in the Add Retailer form.
        # e.g. 12.9716 number field
        elem = page.get_by_role("spinbutton", name="Latitude")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("12.9716")
        
        # -> Enter test retailer details and the specified latitude and longitude in the Add Retailer form.
        # e.g. 77.5946 number field
        elem = page.get_by_role("spinbutton", name="Longitude")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("77.5946")
        
        # -> Dismiss the connector notification and inspect the available choices for the required retailer assignment fields.
        # Close button
        elem = page.get_by_role("button", name="Close")
        await elem.click(timeout=10000)
        
        # -> Dismiss the connector notification and inspect the available choices for the required retailer assignment fields.
        # [internal] get_dropdown_options: index=
        
        # -> Dismiss the connector notification and inspect the available choices for the required retailer assignment fields.
        # [internal] get_dropdown_options: index=
        
        # -> Dismiss the connector notification and inspect the available choices for the required retailer assignment fields.
        # [internal] get_dropdown_options: index=
        
        # -> Inspect the available distributor choices to determine whether the required retailer assignment can be completed.
        # [internal] get_dropdown_options: index=
        
        # -> Inspect the available retailer type and category choices on the Add Retailer form.
        # [internal] get_dropdown_options: index=
        
        # -> Inspect the available retailer type and category choices on the Add Retailer form.
        # [internal] get_dropdown_options: index=
        
        # -> Choose a retailer type and category on the Add Retailer form, then inspect whether the required beat assignment can be completed.
        # Individual stall Kirana store Super market... dropdown
        elem = page.locator("xpath=/html/body/div/div[3]/main/div/div/form/div/div[2]/div[8]/div/select").nth(0)
        await elem.wait_for(state="visible", timeout=10000)
        await elem.select_option("")
        
        # -> Choose a retailer type and category on the Add Retailer form, then inspect whether the required beat assignment can be completed.
        # Category A Category B Category C dropdown
        elem = page.locator("xpath=/html/body/div/div[3]/main/div/div/form/div/div[2]/div[8]/div[2]/select").nth(0)
        await elem.wait_for(state="visible", timeout=10000)
        await elem.select_option("")
        
        # -> Confirm whether the required “Assign to Beat” field has any available choices before deciding whether the form can be completed.
        # [internal] get_dropdown_options: index=
        
        # --> Assertions to verify final state
        
        # --> The retailer form should show the declared offline-save response.
        # Assert-outcome: not verified — the export-time check could not be evaluated
        # Assert: Expected the page to show “Retailer Saved Offline” after the retailer form is submitted.
        await expect(page.locator("#root").nth(0)).to_contain_text("Retailer Saved Offline", timeout=15000), "Expected the page to show \u201cRetailer Saved Offline\u201d after the retailer form is submitted."
        
        # --> Test blocked by environment/access constraints during agent run
        # Reason: TEST BLOCKED The retailer form could not be completed because its required beat assignment has no available choices. The read-only save behavior could not be verified. Observations: - The read-only test session was confirmed before sign-in. - The required “Assign to Beat” field showed 0 beats and only “No beats available.” - The form was not submitted.
        raise AssertionError("Test blocked during agent run: " + "TEST BLOCKED The retailer form could not be completed because its required beat assignment has no available choices. The read-only save behavior could not be verified. Observations: - The read-only test session was confirmed before sign-in. - The required \u201cAssign to Beat\u201d field showed 0 beats and only \u201cNo beats available.\u201d - The form was not submitted." + " — the exported script cannot reproduce a PASS in this environment.")
        await asyncio.sleep(5)

    finally:
        if context:
            await context.close()
        if browser:
            await browser.close()
        if pw:
            await pw.stop()

asyncio.run(run_test())
    