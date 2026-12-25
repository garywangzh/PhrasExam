"""Writing bank: shared across profiles on one browser/device, not per profile."""
from __future__ import annotations

import json
import shutil
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / "_work"
PROFILE_DIR = WORK / "edge-bank-e2e"
SHOTS = WORK / "shots"
for path in (PROFILE_DIR, WORK / "edge-bank-import"):
    if path.exists():
        shutil.rmtree(path)


def st(page):
    return page.evaluate("PhrasExam.getState()")


with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(
        str(PROFILE_DIR),
        executable_path=r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        headless=True,
        viewport={"width": 1365, "height": 920},
        locale="en-US",
        accept_downloads=True,
    )
    page = ctx.pages[0]
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto("http://127.0.0.1:8765/", wait_until="load")
    page.evaluate("PhrasExam.ready")
    page.locator("#profileNameInput").fill("Alice")
    page.locator("#profileNameInput").press("Enter")
    page.locator(".hero-card").wait_for()

    # 1. Collect a good example from the revealed card, then open the bank.
    page.locator('[data-action="start-today"]').click()
    page.locator("#answerInput").wait_for()
    card = page.evaluate("PhrasExam.getCard(PhrasExam.getState().session.queue[0])")
    page.locator("#answerInput").fill(card["answers"][0])
    page.keyboard.press("Enter")
    page.locator(".compare-block").wait_for()
    expect(page.locator('[data-action="bank-add"]')).to_be_visible()
    page.locator('[data-action="bank-add"]').click()
    page.wait_for_function("PhrasExam.getState().bankEntries.length === 1")
    expect(page.locator('[data-action="open-bank-entry"]')).to_contain_text("Saved in Writing bank")
    page.wait_for_timeout(350)
    entry = st(page)["bankEntries"][0]
    assert entry["cardId"] == card["id"]
    assert entry["expression"] == card["answers"][0]
    assert entry["meaning"] == card["prompt"]
    assert entry["sentence"] == ""
    page.locator('[data-action="open-bank-entry"]').click()
    page.locator(".bank-page").wait_for()
    expect(page.locator(".bank-card")).to_have_count(1)
    expect(page.locator(".bank-state")).to_contain_text("Draft")
    expect(page.locator(".bank-idea h2")).to_have_text(card["answers"][0])

    # 2. Write an original sentence + essay note. Autosave to the shared store.
    sentence = "When it comes to protecting the environment, small daily habits matter."
    note = "Environment / suggestion essay — use in the opening paragraph."
    page.locator('[data-bank-field="sentence"]').fill(sentence)
    page.locator('[data-bank-field="note"]').fill(note)
    expect(page.locator(".bank-state")).to_have_text("Sentence saved")
    page.wait_for_timeout(450)
    assert st(page)["bankEntries"][0]["sentence"] == sentence
    page.locator("#profileChip").click()
    page.locator('[data-action="close-overlay"]').click()

    # 3. Reload: the bank comes from IndexedDB, not just memory.
    page.reload(wait_until="load")
    page.evaluate("PhrasExam.ready")
    page.locator(".hero-card").wait_for()
    assert st(page)["bankEntries"][0]["sentence"] == sentence
    page.locator('.bottom-nav [data-nav="bank"]').click()
    page.locator(".bank-page").wait_for()
    expect(page.locator('[data-bank-field="sentence"]')).to_have_value(sentence)
    expect(page.locator('[data-bank-field="note"]')).to_have_value(note)
    page.screenshot(path=str(SHOTS / "40-writing-bank.png"), full_page=True)

    # 4. A different profile sees the same bank, but none of Alice's attempts.
    page.locator("#profileChip").click()
    page.locator('[data-action="switch-profile"]').click()
    page.locator("#profileNameInput").fill("Bob")
    page.locator("#profileNameInput").press("Enter")
    page.locator(".hero-card").wait_for()
    assert len(st(page)["attempts"]) == 0
    assert st(page)["bankEntries"][0]["sentence"] == sentence
    page.locator('.bottom-nav [data-nav="bank"]').click()
    page.locator(".bank-page").wait_for()
    expect(page.locator('[data-bank-field="sentence"]')).to_have_value(sentence)

    # 5. Bob adds a custom idea, not tied to a catalog card.
    page.locator('[data-action="new-bank-idea"]').first.click()
    page.locator("#ideaExpression").fill("a growing number of")
    page.locator("#ideaMeaning").fill("越来越多的（接可数名词复数）")
    page.locator("#ideaExample").fill("A growing number of families choose to travel by high-speed rail.")
    page.locator("#ideaSentence").fill("A growing number of students are choosing to study abroad.")
    page.screenshot(path=str(SHOTS / "41-new-writing-idea.png"))
    page.locator('[data-action="create-bank-idea"]').click()
    page.wait_for_function("PhrasExam.getState().bankEntries.length === 2")
    page.locator("#overlay").wait_for(state="hidden")
    expect(page.locator(".bank-card")).to_have_count(2)
    expect(page.locator(".bank-list")).to_contain_text("a growing number of")
    page.wait_for_timeout(300)
    page.screenshot(path=str(SHOTS / "42-writing-bank-two.png"), full_page=True)
    assert all("profileId" not in e for e in st(page)["bankEntries"])

    # 6. Export from Bob includes the shared bank; importing on a fresh
    # browser profile restores the bank even with a brand-new study profile.
    page.locator("#profileChip").click()
    with page.expect_download() as dl_info:
        page.locator('[data-action="export-current"]').click()
    download = dl_info.value
    backup_path = WORK / "bank-backup.json"
    download.save_as(str(backup_path))
    backup = json.loads(backup_path.read_text(encoding="utf-8"))
    assert len(backup["writingBank"]) == 2
    assert any(e["sentence"].startswith("A growing number") for e in backup["writingBank"])
    page.locator("#overlay").locator('[data-action="close-overlay"]').first.click()

    ctx2 = p.chromium.launch_persistent_context(
        str(WORK / "edge-bank-import"),
        executable_path=r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        headless=True,
        viewport={"width": 1365, "height": 920},
        locale="en-US",
    )
    page2 = ctx2.pages[0]
    page2.goto("http://127.0.0.1:8765/", wait_until="load")
    page2.evaluate("PhrasExam.ready")
    page2.locator("#profileNameInput").fill("Carol")
    page2.locator("#profileNameInput").press("Enter")
    page2.locator(".hero-card").wait_for()
    page2.locator("#fileInput").set_input_files(str(backup_path))
    expect(page2.locator("#overlay")).to_contain_text("2 Writing bank ideas")
    page2.locator('[data-action="import-new"]').click()
    page2.wait_for_function("PhrasExam.getState().bankEntries.length === 2")
    page2.locator("#overlay").wait_for(state="hidden")
    st2 = st(page2)
    assert any(e["sentence"] == sentence for e in st2["bankEntries"])
    assert any(e["expression"] == "a growing number of" for e in st2["bankEntries"])
    ctx2.close()

    # 7. Deleting a profile keeps the shared bank and Alice's own record.
    page.locator("#profileChip").click()
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator('[data-action="delete-profile"]').click()
    page.locator("#profileNameInput").wait_for()
    page.wait_for_timeout(300)
    page.locator("#profileNameInput").fill("Alice")
    page.locator("#profileNameInput").press("Enter")
    page.locator(".hero-card").wait_for()
    assert len(st(page)["attempts"]) == 0
    assert len(st(page)["bankEntries"]) == 2
    page.locator('.bottom-nav [data-nav="bank"]').click()
    page.locator(".bank-page").wait_for()
    expect(page.locator(".bank-card")).to_have_count(2)
    expect(page.locator('[data-bank-field="sentence"]').first).not_to_have_value("")

    # 8. Phone viewport: five nav tabs fit, editor and filters usable.
    ctx.close()
    mobile_dir = WORK / "edge-bank-mobile"
    if mobile_dir.exists():
        shutil.rmtree(mobile_dir)
    ctx3 = p.chromium.launch_persistent_context(
        str(mobile_dir),
        executable_path=r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        headless=True,
        viewport={"width": 390, "height": 844},
        device_scale_factor=2,
        is_mobile=True,
        has_touch=True,
        locale="en-US",
    )
    page3 = ctx3.pages[0]
    page3.goto("http://127.0.0.1:8765/", wait_until="load")
    page3.evaluate("PhrasExam.ready")
    page3.locator("#profileNameInput").fill("Mobile")
    page3.locator("#profileNameInput").press("Enter")
    page3.locator(".hero-card").wait_for()
    assert page3.locator(".bottom-nav button").count() == 5
    assert page3.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
    page3.locator('.bottom-nav [data-nav="bank"]').tap()
    page3.locator(".bank-page").wait_for()
    page3.locator('[data-action="new-bank-idea"]').first.tap()
    page3.locator("#ideaExpression").fill("broaden one's horizons")
    page3.locator("#ideaSentence").fill("Reading widely can broaden our horizons.")
    page3.locator('[data-action="create-bank-idea"]').tap()
    page3.wait_for_function("PhrasExam.getState().bankEntries.length === 1")
    page3.locator("#overlay").wait_for(state="hidden")
    assert page3.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
    page3.wait_for_timeout(300)
    page3.screenshot(path=str(SHOTS / "43-mobile-writing-bank.png"), full_page=True)
    ctx3.close()

    print("WRITING_BANK_E2E_OK")
    if errors:
        raise SystemExit("Console/page errors: " + "\n".join(errors))
