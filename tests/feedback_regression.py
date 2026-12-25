"""Regression for the crucial/critical diagnostic feedback (2026-12-25)."""
from pathlib import Path
import shutil
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / "_work"
PROFILE = WORK / "edge-feedback-profile"
if PROFILE.exists():
    shutil.rmtree(PROFILE)

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        str(PROFILE),
        executable_path=r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        headless=True,
        viewport={"width": 1365, "height": 920},
        locale="en-US",
        color_scheme="dark",
    )
    page = ctx.pages[0]
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto("http://127.0.0.1:8765/", wait_until="load")
    page.evaluate("PhrasExam.ready")
    expect(page.locator("#overlay")).to_be_visible()
    page.locator("#profileNameInput").fill("Reviewer")
    page.locator("#profileNameInput").press("Enter")
    page.locator(".hero-card").wait_for()
    page.locator('[data-action="start-diagnostic"]').click()
    page.locator(".study-card").wait_for()
    # The task type is a distinct banner, not mixed into the Chinese prompt.
    expect(page.locator(".question-type .qt-label")).to_have_text("Question type")
    expect(page.locator(".question-type .qt-name")).to_have_text("Precision choice")
    expect(page.locator(".qt-instruction")).to_have_text("Write the most precise word or phrase for this meaning.")
    expect(page.locator(".qt-set")).to_contain_text("重要与关键")
    expect(page.locator(".prompt-zh")).to_have_text("至关重要的；决定成败的")
    expect(page.locator(".prompt-kicker")).to_have_text("MEANING TO EXPRESS")
    page.wait_for_timeout(350)
    page.screenshot(path=str(WORK / "shots" / "30-type-banner-dark.png"))
    page.locator("#answerInput").fill("critical")
    page.keyboard.press("Enter")
    page.locator(".compare-block").wait_for()
    expect(page.locator(".match-pill")).to_have_text("Accepted variant")
    expect(page.locator(".variant-line")).to_contain_text("Also accepted")
    expect(page.locator(".variant-line")).to_contain_text("critical")
    expect(page.locator(".note-box")).to_contain_text("critical 也可接受")
    expect(page.locator(".note-box")).to_contain_text("critical thinking")
    expect(page.locator(".question-type.compact .qt-name")).to_have_text("Precision choice")
    page.wait_for_timeout(400)
    page.screenshot(path=str(WORK / "shots" / "31-critical-accepted-dark.png"))
    print("CRUCIAL_CRITICAL_FEEDBACK_OK", errors)
    ctx.close()
