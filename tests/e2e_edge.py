"""End-to-end acceptance test against the installed Microsoft Edge."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
WORK = ROOT / "_work"
PROFILE_DIR = WORK / "edge-e2e-profile"
SHOTS = WORK / "shots"
SHOTS.mkdir(parents=True, exist_ok=True)
if PROFILE_DIR.exists():
    shutil.rmtree(PROFILE_DIR)


def state(page):
    return page.evaluate("PhrasExam.getState()")


def current_card(page):
    return page.evaluate(
        "(() => { const s = PhrasExam.getState(); const store = PhrasExam.getState(); return null; })()"
    )


def js_current(page):
    return page.evaluate(
        """() => {
          const raw = PhrasExam.getState();
          // The public hook intentionally returns only plain state; the UI
          // always has the current prompt and feedback buttons to inspect.
          const prompt = document.querySelector('.prompt-zh')?.textContent || '';
          return { state: raw, prompt };
        }"""
    )


def fill_and_reveal(page, answer):
    page.locator("#answerInput").fill(answer)
    page.keyboard.press("Enter")
    page.locator(".compare-block").wait_for()


with sync_playwright() as p:
    context = p.chromium.launch_persistent_context(
        str(PROFILE_DIR),
        executable_path=EDGE,
        headless=True,
        viewport={"width": 1365, "height": 920},
        locale="zh-CN",
        accept_downloads=True,
    )
    page = context.pages[0]
    errors: list[str] = []
    page.on("console", lambda m: errors.append(f"console {m.type}: {m.text}") if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
    page.goto("http://127.0.0.1:8765/", wait_until="load")
    page.evaluate("PhrasExam.ready")
    page.wait_for_timeout(400)

    # 1. Fresh device / chooser / name input.
    expect(page.locator("#overlay")).to_be_visible()
    expect(page.locator("#profileList")).to_contain_text("No profiles yet")
    page.locator("#profileNameInput").fill("Alice")
    page.locator("#profileNameInput").press("Enter")
    page.locator(".hero-card").wait_for()
    assert state(page)["profiles"][0]["name"] == "Alice"
    assert "Start today’s review" in page.locator("#main").inner_text()
    page.screenshot(path=str(SHOTS / "10-dashboard.png"))

    # 2. Start via keyboard; blank Enter is rejected; typing then Enter reveals.
    page.keyboard.press("Enter")
    page.locator("#answerInput").wait_for()
    expect(page.locator("#answerInput")).to_be_focused()
    first = page.evaluate("PhrasExam.getCard(PhrasExam.getState().session.queue[PhrasExam.getState().session.index])")
    assert first["id"] == "PREP-0392", first["id"]
    page.keyboard.press("Enter")
    expect(page.locator("#answerError")).to_be_visible()
    assert state(page)["session"]["current"]["revealed"] is False
    page.screenshot(path=str(SHOTS / "11-typed-question.png"))
    fill_and_reveal(page, first["answers"][0])
    expect(page.locator(".reference-answer")).to_contain_text("when it comes to")
    expect(page.locator(".match-pill")).to_contain_text("Literal match")
    expect(page.locator(".diff-text .same").first).to_be_visible()
    page.wait_for_timeout(400)
    page.screenshot(path=str(SHOTS / "12-compare.png"))
    # Mark cause by keyboard, rate, then undo from the focused next textarea.
    page.keyboard.press("e")
    expect(page.locator('[data-action="toggle-cause"][data-cause="preposition"]')).to_have_attribute("aria-pressed", "true")
    page.keyboard.press("3")
    page.wait_for_timeout(150)
    st = state(page)
    assert len(st["attempts"]) == 1 and st["attempts"][0]["rating"] == 3
    assert st["attempts"][0]["causes"] == ["preposition"]
    page.keyboard.press("Control+z")
    page.wait_for_timeout(200)
    st = state(page)
    assert len(st["attempts"]) == 0
    assert st["session"]["current"]["revealed"] is True
    assert st["session"]["current"]["input"] == first["answers"][0]
    page.keyboard.press("3")
    page.wait_for_timeout(200)
    assert len(state(page)["attempts"]) == 1

    # 3. Finish the 8-card daily queue by typing each primary reference.
    guard = 0
    while not state(page)["session"]["finished"] and guard < 20:
        guard += 1
        st = state(page)
        cid = st["session"]["queue"][st["session"]["index"]]
        card = page.evaluate("(id) => PhrasExam.getCard(id)", cid)
        assert card is not None
        fill_and_reveal(page, card["answers"][0])
        page.keyboard.press("3")
        page.wait_for_timeout(120)
    st = state(page)
    assert st["session"]["finished"] is True, (guard, st["session"]["index"], len(st["session"]["queue"]))
    assert len(st["attempts"]) == 8
    assert all(a["rating"] == 3 for a in st["attempts"])
    expect(page.locator(".finish-card")).to_contain_text("You finished this round")
    expect(page.locator(".finish-stats .good strong")).to_have_text("8")
    page.screenshot(path=str(SHOTS / "13-finish.png"))
    page.keyboard.press("Enter")
    page.locator(".hero-card").wait_for()
    st = state(page)
    assert st["view"] == "home"
    assert st["plan"]["newDone"] == 8 and st["plan"]["newRemaining"] == 0 and not st["plan"]["fresh"]
    # First item was correct: first interval = 2 days, not yet mastered.
    first_state = st["cardStates"]["PREP-0392"]
    assert first_state["streak"] == 1 and first_state["mastered"] is False
    assert first_state["dueAt"] - first_state["lastAttemptAt"] == 2 * 86400000

    # 4. Reload keeps the profile, attempts and schedule in IndexedDB.
    page.reload(wait_until="load")
    page.evaluate("PhrasExam.ready")
    page.locator(".hero-card").wait_for()
    assert state(page)["profileId"] == st["profileId"]
    assert len(state(page)["attempts"]) == 8

    # 5. History log and coverage views.
    page.locator('.bottom-nav [data-nav="history"]').click()
    page.locator(".history-page").wait_for()
    assert page.locator(".history-item").count() == 8
    page.locator('[data-action="history-tab"][data-tab="coverage"]').click()
    expect(page.locator(".coverage-hero")).to_contain_text("14-DAY CORE")
    expect(page.locator(".coverage-rows")).to_contain_text("Word choice")
    page.screenshot(path=str(SHOTS / "14-history-coverage.png"), full_page=True)
    page.locator('.bottom-nav [data-nav="home"]').click()
    page.locator(".hero-card").wait_for()

    # 6. Review tables and searchable library.
    page.locator('.bottom-nav [data-nav="decks"]').click()
    page.locator(".review-page").wait_for()
    assert page.locator(".cluster-card").count() == 21
    expect(page.locator(".cluster-list")).to_contain_text("因果：导致")
    page.screenshot(path=str(SHOTS / "15-clusters.png"))
    page.locator('[data-action="guide-tab"][data-tab="topics"]').click()
    expect(page.locator(".guide-body")).to_contain_text("Tense & time adverbials")
    page.locator('[data-action="guide-tab"][data-tab="patterns"]').click()
    expect(page.locator(".pattern-groups")).to_contain_text("as引导时间状语从句")
    page.locator('[data-action="guide-tab"][data-tab="life"]').click()
    expect(page.locator(".life-groups")).to_contain_text("Clothing & Fashion")
    page.locator('[data-action="guide-tab"][data-tab="polysemy"]').click()
    expect(page.locator(".guide-body")).to_contain_text("fare")
    # Topic practice starts a custom session.
    page.locator('[data-action="guide-tab"][data-tab="topics"]').click()
    page.locator(".topic-card > summary").first.click()
    page.locator(".topic-card").first.locator('[data-action="practice-ids"]').click()
    page.locator(".study-card").wait_for()
    assert state(page)["session"]["mode"] == "deck"
    assert len(state(page)["session"]["queue"]) == 10
    page.locator('[data-action="leave-session"]').click()
    page.locator(".hero-card").wait_for()
    page.locator('.bottom-nav [data-nav="library"]').click()
    page.locator("#librarySearch").fill("account for")
    page.wait_for_timeout(200)
    assert page.locator("#libraryList .lib-item").count() >= 1
    expect(page.locator("#libraryList")).to_contain_text("account for")
    expect(page.locator("#libraryList")).to_contain_text("解释")
    page.screenshot(path=str(SHOTS / "16-library.png"))
    page.locator("#librarySearch").fill("共鸣")
    expect(page.locator("#libraryList")).to_contain_text("产生共鸣")
    page.locator("#librarySearch").fill("call in")
    expect(page.locator("#libraryList")).to_contain_text("call in")
    expect(page.locator("#libraryList")).to_contain_text("Editorial supplement")
    page.locator('.bottom-nav [data-nav="home"]').click()
    page.locator(".hero-card").wait_for()

    # 7. Settings and a real backup download.
    page.locator("#profileChip").click()
    page.locator('[data-action="set-theme"][data-value="dark"]').click()
    expect(page.locator("html")).to_have_attribute("data-theme", "dark")
    page.locator('[data-action="set-new-per-day"][data-value="10"]').click()
    expect(page.locator('[data-action="set-new-per-day"][data-value="10"]')).to_have_class("active")
    assert next(p for p in state(page)["profiles"] if p["id"] == state(page)["profileId"])["settings"]["newPerDay"] == 10
    page.locator('[data-action="set-theme"][data-value="auto"]').click()
    page.locator('[data-action="set-new-per-day"][data-value="8"]').click()
    page.wait_for_timeout(150)
    with page.expect_download() as download_info:
        page.locator('[data-action="export-current"]').click()
    download = download_info.value
    backup_path = WORK / "backup-alice.json"
    download.save_as(str(backup_path))
    backup = json.loads(backup_path.read_text(encoding="utf-8"))
    assert backup["schema"] == "phrasexam-backup" and backup["profile"]["name"] == "Alice"
    assert len(backup["attempts"]) == 8
    assert "token" not in backup_path.read_text(encoding="utf-8").lower()
    page.locator("#overlay").locator('[data-action="close-overlay"]').first.click()

    # 8. A second profile starts clean; merge import copies log without overwriting.
    page.locator("#profileChip").click()
    page.locator('[data-action="switch-profile"]').click()
    page.locator("#profileNameInput").fill("Bob")
    page.locator("#profileNameInput").press("Enter")
    page.locator(".hero-card").wait_for()
    assert state(page)["profiles"][0]["name"] == "Alice"
    assert state(page)["profileId"] and state(page)["profiles"][1]["name"] == "Bob"
    assert len(state(page)["attempts"]) == 0
    page.locator("#fileInput").set_input_files(str(backup_path))
    page.locator('[data-action="import-merge"]').wait_for()
    page.locator('[data-action="import-merge"]').click()
    page.wait_for_function("PhrasExam.getState().attempts.length === 8")
    page.locator("#overlay").wait_for(state="hidden")
    st = state(page)
    assert len(st["attempts"]) == 8 and len(st["cardStates"]) == 8
    assert all(a["profileId"] == st["profileId"] for a in st["attempts"])
    # Import the same records again: deduplicated.
    page.locator("#fileInput").evaluate("(el) => { el.value = ''; }")
    page.locator("#fileInput").set_input_files(str(backup_path))
    page.locator('[data-action="import-merge"]').click()
    page.locator("#overlay").wait_for(state="hidden")
    page.wait_for_timeout(250)
    assert len(state(page)["attempts"]) == 8

    # 9. Import as a new profile and delete it.
    page.locator("#fileInput").evaluate("(el) => { el.value = ''; }")
    page.locator("#fileInput").set_input_files(str(backup_path))
    page.locator('[data-action="import-new"]').wait_for()
    before_ids = {p["id"] for p in state(page)["profiles"]}
    page.locator('[data-action="import-new"]').click()
    page.wait_for_function(f"() => !{json.dumps(list(before_ids))}.includes(PhrasExam.getState().profileId)")
    page.locator("#overlay").wait_for(state="hidden")
    st = state(page)
    assert len(st["attempts"]) == 8
    imported_name = next(p["name"] for p in st["profiles"] if p["id"] == st["profileId"])
    assert "imported" in imported_name
    page.locator("#profileChip").click()
    page.once("dialog", lambda dialog: dialog.accept())
    page.locator('[data-action="delete-profile"]').click()
    page.locator("#overlay").wait_for()
    page.wait_for_timeout(250)
    assert len(state(page)["profiles"]) == 2
    expect(page.locator("#profileList")).to_contain_text("Alice")
    expect(page.locator("#profileList")).to_contain_text("Bob")
    assert state(page)["profileId"] is None

    # 10. Offline shell: ensure a controlled page, then reload without network.
    page.locator("#profileNameInput").fill("Alice")
    page.locator("#profileNameInput").press("Enter")
    page.locator(".hero-card").wait_for()
    page.evaluate("navigator.serviceWorker.ready.then(() => true)")
    page.wait_for_timeout(800)
    page.reload(wait_until="load")
    page.evaluate("PhrasExam.ready")
    page.locator(".hero-card").wait_for()
    context.set_offline(True)
    try:
        page.reload(wait_until="load", timeout=15000)
        page.evaluate("PhrasExam.ready")
        page.locator(".hero-card").wait_for(timeout=10000)
        assert len(state(page)["attempts"]) == 8
        offline_ok = True
    except Exception as exc:
        offline_ok = False
        errors.append(f"offline reload failed: {exc}")
    finally:
        context.set_offline(False)
    print("OFFLINE_OK", offline_ok)
    print("PAGE_ERRORS", errors)
    context.close()

    # 11. Close the entire browser, then reopen: sessionStorage is gone but
    # IndexedDB profiles survive and the chooser is shown again.
    context2 = p.chromium.launch_persistent_context(
        str(PROFILE_DIR), executable_path=EDGE, headless=True, viewport={"width": 1365, "height": 920}, locale="zh-CN"
    )
    page2 = context2.pages[0]
    page2.goto("http://127.0.0.1:8765/", wait_until="load")
    page2.evaluate("PhrasExam.ready")
    page2.wait_for_timeout(300)
    expect(page2.locator("#overlay")).to_be_visible()
    expect(page2.locator("#profileNameInput")).to_be_focused()
    expect(page2.locator("#profileList")).to_contain_text("Alice")
    expect(page2.locator("#profileList")).to_contain_text("Bob")
    page2.keyboard.type("Alice")
    page2.keyboard.press("Enter")
    page2.locator(".hero-card").wait_for()
    assert len(state(page2)["attempts"]) == 8
    context2.close()

    # 12. Phone-sized Edge viewport, touch flow and no horizontal overflow.
    mobile_dir = WORK / "edge-e2e-mobile"
    if mobile_dir.exists():
        shutil.rmtree(mobile_dir)
    context3 = p.chromium.launch_persistent_context(
        str(mobile_dir),
        executable_path=EDGE,
        headless=True,
        viewport={"width": 390, "height": 844},
        device_scale_factor=2,
        is_mobile=True,
        has_touch=True,
        locale="zh-CN",
    )
    page3 = context3.pages[0]
    page3.goto("http://127.0.0.1:8765/", wait_until="load")
    page3.evaluate("PhrasExam.ready")
    page3.locator("#profileNameInput").fill("Mobile")
    page3.locator("#profileNameInput").press("Enter")
    page3.locator(".hero-card").wait_for()
    assert page3.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
    page3.screenshot(path=str(SHOTS / "20-mobile-home.png"))
    page3.locator('[data-action="start-today"]').tap()
    page3.locator("#answerInput").wait_for()
    page3.screenshot(path=str(SHOTS / "21-mobile-question.png"))
    c = page3.evaluate("PhrasExam.getCard(PhrasExam.getState().session.queue[0])")
    page3.locator("#answerInput").tap()
    page3.locator("#answerInput").fill(c["answers"][0])
    page3.locator('[data-action="submit-answer"]').tap()
    page3.locator(".compare-block").wait_for()
    assert page3.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
    page3.locator(".session-scroll").evaluate("(el) => el.scrollIntoView({block:'start'})")
    page3.screenshot(path=str(SHOTS / "22-mobile-compare.png"), full_page=False)
    page3.locator('[data-action="rate"][data-rating="3"]').tap()
    page3.locator("#answerInput").wait_for()
    assert len(state(page3)["attempts"]) == 1
    assert state(page3)["attempts"][0]["rating"] == 3
    context3.close()

    print("ALL_E2E_ASSERTIONS_PASSED")
    if errors:
        raise SystemExit("Console/page errors: " + "\n".join(errors))
