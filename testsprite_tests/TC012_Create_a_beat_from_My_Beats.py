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
        
        # -> Open the specified sign-in page and inspect its visible form before entering credentials.
        await page.goto(BASE_URL + "/auth")
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
        
        # -> Enter the supplied email and password, then submit the sign-in form once using “Sign In as User”.
        # Enter your email email field
        elem = page.get_by_role("textbox", name="Email Address")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill(os.environ["QA_TEST_EMAIL"])
        
        # -> Enter the supplied email and password, then submit the sign-in form once using “Sign In as User”.
        # Enter your password password field
        elem = page.get_by_role("textbox", name="Enter your password")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill(os.environ["QA_TEST_PASSWORD"])
        
        # -> Enter the supplied email and password, then submit the sign-in form once using “Sign In as User”.
        # Sign In as User button
        elem = page.get_by_role("button", name="Sign In as User")
        await elem.click(timeout=10000)
        
        # -> Open the My Beats page and check whether beat creation is available.
        await page.goto(BASE_URL + "/my-beats")
        try:
            await page.wait_for_load_state("domcontentloaded", timeout=5000)
        except Exception:
            pass
        
        # -> Dismiss the connector notification and check the visible read-only session counter on My Beats before opening beat creation.
        # Close button
        elem = page.get_by_role("button", name="Close")
        await elem.click(timeout=10000)
        
        # -> Open the “Create New Beat” form and inspect its visible fields before entering a beat name.
        # Create New Beat button
        elem = page.get_by_role("button", name="Create New Beat")
        await elem.click(timeout=10000)
        
        # -> Enter a test name in the “Beat Name” field and inspect whether the “Create Beat” action becomes available.
        # Enter beat name text field
        elem = page.get_by_role("textbox", name="Beat Name")
        await elem.wait_for(state="visible", timeout=10000)
        await elem.fill("QA Readonly Beat")
        
        # -> Click “Create Beat (0 retailers)” and check the immediate on-screen result.
        # Create Beat (0 retailers) button
        elem = page.get_by_role("button", name="Create Beat (0 retailers)")
        await elem.click(timeout=10000)
        
        # -> Close the “Create New Beat” dialog and check the read-only session banner for the held-back request count.
        # Close button
        elem = page.get_by_role("button", name="Close")
        await elem.click(timeout=10000)
        
        # --> Assertions to verify final state
        
        # --> The create attempt is blocked with a failure message.
        # Assert-outcome: not verified — the export-time check could not be evaluated
        # Assert: Expected the page to show “Failed to create beat” after the create attempt.
        await expect(page.locator("#root").nth(0)).to_contain_text("Failed to create beat", timeout=15000), "Expected the page to show \u201cFailed to create beat\u201d after the create attempt."
        
        # --> The read-only session banner reports a held-back request after the create attempt.
        # Assert-outcome: not verified — the export-time check could not be evaluated
        # Assert: Expected the page to show the held-back request counter after the create attempt.
        # Corrected by hand: TestSprite looked for the counter inside #root, but the label of the
        # read-only session is a button of its own outside it (src/lib/readOnlySession/banner.ts).
        await expect(page.locator("#read-only-session-banner")).to_contain_text("held back:", timeout=15000), "Expected the page to show the held-back request counter after the create attempt."
        await asyncio.sleep(5)

    finally:
        if context:
            await context.close()
        if browser:
            await browser.close()
        if pw:
            await pw.stop()

asyncio.run(run_test())
    