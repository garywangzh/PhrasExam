from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
OUT = ROOT / "_work" / "shots"
OUT.mkdir(parents=True, exist_ok=True)


with sync_playwright() as p:
    context = p.chromium.launch_persistent_context(
        str(ROOT / "_work" / "edge-probe"),
        executable_path=EDGE,
        headless=True,
        viewport={"width": 1365, "height": 920},
        locale="zh-CN",
    )
    page = context.pages[0]
    errors = []
    page.on("console", lambda m: errors.append(f"console {m.type}: {m.text}") if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto("http://127.0.0.1:8765/", wait_until="load")
    page.evaluate("window.PhrasExam.ready")
    page.wait_for_timeout(500)
    print("title", page.title())
    print("overlay", page.locator("#overlay").get_attribute("hidden"))
    print("picker text", page.locator("#overlay").inner_text()[:300])
    page.screenshot(path=str(OUT / "01-picker.png"))
    page.locator("#profileNameInput").fill("测试甲")
    page.locator("#profileNameInput").press("Enter")
    page.wait_for_timeout(700)
    print("profile chip", page.locator("#profileChip").inner_text())
    print("main", page.locator("#main").inner_text()[:800])
    print("state", page.evaluate("({view:PhrasExam.getState().view, cards:PhrasExam.data.cards.length, plan:PhrasExam.getPlan()})"))
    page.screenshot(path=str(OUT / "02-home.png"), full_page=True)
    print("errors", errors)
    print("profiles", page.evaluate("PhrasExam.getState().profiles"))
    context.close()
