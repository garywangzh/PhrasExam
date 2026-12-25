"""End-to-end shared examples flow against the real Cloudflare Pages backend.

Run with the local app server or:
  PHRASEXAM_URL=https://garywangzh.github.io/PhrasExam/ python tests/shared_examples_e2e.py
The test withdraws its temporary contribution in a finally block.
"""
from __future__ import annotations

import os
import shutil
import time
import uuid
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / "_work"
APP_URL = os.environ.get("PHRASEXAM_URL", "http://127.0.0.1:8765/")
API = "https://phrasexam-api.pages.dev"
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
SHOTS = WORK / "shots"


def state(page):
    return page.evaluate("PhrasExam.getState()")


with sync_playwright() as p:
    dir1 = WORK / "edge-shared-contributor"
    dir2 = WORK / "edge-shared-reader"
    for d in (dir1, dir2):
        if d.exists():
            shutil.rmtree(d)
    ctx1 = p.chromium.launch_persistent_context(str(dir1), executable_path=EDGE, headless=True, viewport={"width": 1365, "height": 920}, locale="en-US")
    page = ctx1.pages[0]
    errors: list[str] = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(APP_URL, wait_until="load", timeout=45000)
    page.evaluate("PhrasExam.ready")
    page.locator("#profileNameInput").fill("Contributor")
    page.locator("#profileNameInput").press("Enter")
    page.locator(".hero-card").wait_for()
    unique = "shared e2e " + uuid.uuid4().hex[:10]
    phrase = "to " + unique
    first_sentence = f"Keeping a journal can help us {phrase}."
    second_sentence = f"Keeping a journal can help us {phrase} and think more clearly."
    created_id = ""
    created_token = ""
    try:
        page.locator('.bottom-nav [data-nav="bank"]').click()
        page.locator(".bank-page").wait_for()
        page.locator('[data-action="new-bank-idea"]').first.click()
        page.locator("#ideaExpression").fill(phrase)
        page.locator("#ideaMeaning").fill("用于记录与反思的测试表达")
        page.locator("#ideaSentence").fill(first_sentence)
        page.locator('[data-action="create-bank-idea"]').click()
        page.wait_for_function("PhrasExam.getState().bankEntries.length === 1")
        page.locator("#overlay").wait_for(state="hidden")
        entry_id = state(page)["bankEntries"][0]["id"]
        share = page.locator(f"#share-btn-{entry_id}")
        expect(share).to_have_text("Contribute to shared examples")
        share.click()
        page.wait_for_function("PhrasExam.getState().bankEntries.some(e => e.sharedId && e.sharedToken && e.sharedSentence)", timeout=90000)
        entry = state(page)["bankEntries"][0]
        created_id, created_token = entry["sharedId"], entry["sharedToken"]
        assert entry["note"] == ""
        assert entry["sharedSentence"] == first_sentence
        expect(page.locator(f"#share-btn-{entry_id}")).to_have_text("Shared · up to date")
        page.wait_for_function(f"PhrasExam.getState().sharedStatus === 'ready' && PhrasExam.getState().sharedExamples.some(i => i.id === {created_id!r})", timeout=90000)
        expect(page.locator(f'.shared-card[data-shared-id="{created_id}"]')).to_contain_text("YOURS")
        expect(page.locator(f'.shared-card[data-shared-id="{created_id}"]')).to_contain_text(first_sentence)
        page.wait_for_timeout(350)
        page.screenshot(path=str(SHOTS / "50-shared-submitted.png"), full_page=True)
        print("SUBMITTED", created_id)

        # 2. A separate browser profile (different device data) sees it from the backend.
        ctx2 = p.chromium.launch_persistent_context(str(dir2), executable_path=EDGE, headless=True, viewport={"width": 1365, "height": 920}, locale="en-US")
        reader = ctx2.pages[0]
        reader.on("pageerror", lambda e: errors.append(str(e)))
        reader.goto(APP_URL, wait_until="load", timeout=45000)
        reader.evaluate("PhrasExam.ready")
        reader.locator("#profileNameInput").fill("Reader")
        reader.locator("#profileNameInput").press("Enter")
        reader.locator(".hero-card").wait_for()
        reader.locator('.bottom-nav [data-nav="bank"]').click()
        reader.locator(".bank-page").wait_for()
        reader.wait_for_function("PhrasExam.getState().sharedStatus === 'ready'", timeout=90000)
        reader.locator("#sharedSearch").fill(unique)
        reader.wait_for_function(f"PhrasExam.getState().sharedStatus === 'ready' && PhrasExam.getState().sharedExamples.some(i => i.sentence.includes({unique!r}))", timeout=90000)
        expect(reader.locator(f'.shared-card[data-shared-id="{created_id}"]')).to_contain_text(first_sentence)
        print("VISIBLE_TO_READER")

        # 3. Contributor edits the local sentence and updates the shared copy.
        page.locator('[data-bank-field="sentence"]').fill(second_sentence)
        expect(page.locator(f"#share-btn-{entry_id}")).to_have_text("Update shared example")
        expect(page.locator(f"#share-btn-{entry_id}")).to_be_enabled()
        page.locator(f"#share-btn-{entry_id}").click()
        page.wait_for_function("PhrasExam.getState().bankEntries[0].sharedSentence && PhrasExam.getState().bankEntries[0].sharedSentence.endsWith('think more clearly.')", timeout=90000)
        expect(page.locator(f"#share-btn-{entry_id}")).to_have_text("Shared · up to date")
        page.wait_for_function(f"PhrasExam.getState().sharedStatus === 'ready' && PhrasExam.getState().sharedExamples.some(i => i.id === {created_id!r} && i.sentence.endsWith('think more clearly.'))", timeout=90000)

        # Reader searches again and refreshes the backend list.
        reader.locator('[data-action="refresh-shared"]').click()
        reader.wait_for_function(f"PhrasExam.getState().sharedStatus === 'ready' && PhrasExam.getState().sharedExamples.some(i => i.id === {created_id!r} && i.sentence.endsWith('think more clearly.'))", timeout=90000)
        expect(reader.locator(f'.shared-card[data-shared-id="{created_id}"]')).to_contain_text(second_sentence)
        reader.screenshot(path=str(SHOTS / "51-shared-reader.png"), full_page=True)
        print("UPDATED_AND_VISIBLE")

        # 4. Contributor withdraws it; the local idea remains.
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator('[data-action="withdraw-shared"]').click()
        page.wait_for_function("PhrasExam.getState().bankEntries[0].sharedId === undefined", timeout=90000)
        assert state(page)["bankEntries"][0]["sentence"] == second_sentence
        expect(page.locator(f"#share-btn-{entry_id}")).to_have_text("Contribute to shared examples")
        page.wait_for_function(f"PhrasExam.getState().sharedStatus === 'ready' && !PhrasExam.getState().sharedExamples.some(i => i.id === {created_id!r})", timeout=90000)
        reader.locator('[data-action="refresh-shared"]').click()
        reader.wait_for_function(f"PhrasExam.getState().sharedStatus === 'ready' && !PhrasExam.getState().sharedExamples.some(i => i.id === {created_id!r})", timeout=90000)
        print("WITHDRAWN_AND_LOCAL_KEPT")
        ctx2.close()
        created_id = ""
    finally:
        # Best-effort cleanup if an assertion failed before the UI withdrawal.
        try:
            if created_id and created_token:
                page.evaluate(
                    "async ({id, token}) => { await fetch('https://phrasexam-api.pages.dev/api/examples/' + id, {method:'DELETE', headers:{'Content-Type':'application/json'}, body: JSON.stringify({editToken: token})}); }",
                    {"id": created_id, "token": created_token},
                )
                print("CLEANED_AFTER_FAILURE")
        except Exception as cleanup_error:
            print("CLEANUP_FAILED", cleanup_error)
        ctx1.close()
    print("SHARED_EXAMPLES_E2E_OK", errors)
