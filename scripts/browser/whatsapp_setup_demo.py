"""Exercise the local WhatsApp setup draft with synthetic accounts and no providers."""
import secrets

from playwright.sync_api import expect, sync_playwright

BASE = "http://localhost:3000"


def register(page):
    page.goto(BASE + "/register")
    for name, value in {
        "name": "Workspace owner",
        "email": f"whatsapp-{secrets.token_hex(8)}@example.test",
        "password": secrets.token_hex(18),
    }.items():
        page.locator(f"[name={name}]:visible").fill(value)
    page.get_by_role("button", name="Create account").click()
    page.wait_for_url("**/onboarding")


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox"])
    outsider = browser.new_page()
    register(outsider)
    for width, height in [(1440, 900), (390, 844)]:
        context = browser.new_context(viewport={"width": width, "height": height})
        owner = context.new_page()
        register(owner)
        owner.locator("[name=businessName]").fill("Oak & Clay Studio")
        owner.locator("[name=locationName]").fill("Studio")
        owner.locator("select").select_option("UTC")
        owner.get_by_role("button", name="Create workspace").click()
        owner.get_by_role("navigation", name="Workspace").get_by_role("link", name="WhatsApp", exact=True).click()
        expect(owner.get_by_role("heading", name="WhatsApp setup")).to_be_visible()
        expect(owner.get_by_role("heading", name="Publish an AI employee")).to_be_visible()
        expect(owner.get_by_role("link", name="Open AI employee studio")).to_be_visible()
        setup_url = owner.url
        nav = owner.get_by_role("navigation", name="Workspace", exact=True)
        expect(nav.get_by_role("link", name="WhatsApp", exact=True)).to_have_attribute("aria-current", "page")
        nav.get_by_role("link", name="Business Connect").click()
        expect(nav.get_by_role("link", name="Business Connect")).to_have_attribute("aria-current", "page")
        nav.get_by_role("link", name="WhatsApp", exact=True).click()
        account = owner.get_by_label("WhatsApp Business Account ID")
        phone = owner.get_by_label("Phone number ID")
        account.fill("123456789012345")
        phone.fill("123456789012346")
        owner.get_by_role("button", name="Save setup details").click()
        owner.wait_for_url("**/whatsapp?setup=saved")
        expect(owner.get_by_role("status")).to_have_text("Setup details saved.")
        owner.reload()
        expect(account).to_have_value("123456789012345")
        expect(phone).to_have_value("123456789012346")
        expect(owner.get_by_text("Awaiting platform route authorization", exact=True)).to_be_visible()
        expect(owner.get_by_role("link", name="Open conversations", exact=True)).to_have_count(0)
        assert owner.evaluate("document.documentElement.scrollWidth <= innerWidth")

        nav.get_by_role("link", name="Overview").click()
        expect(owner.get_by_text("Account details saved. Check connection status in setup.", exact=True)).to_be_visible()
        nav.get_by_role("link", name="WhatsApp", exact=True).click()

        outsider.goto(setup_url)
        expect(outsider.get_by_text("404", exact=True)).to_be_visible()
        expect(outsider.locator("[name=accountId]")).to_have_count(0)
        context.close()
        print(f"{width}x{height}: WhatsApp setup passed", flush=True)
    outsider.close()
    browser.close()
