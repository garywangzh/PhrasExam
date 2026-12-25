# PhrasExam

**Write first. Check closely.**

Typed English output practice for translation and writing, built from the supplied senior-high-school vocabulary handouts. The interface is in concise English; the original Chinese prompts, English references and source notes are kept as study material.

**Open the app:** <https://garywangzh.github.io/PhrasExam/>

![PhrasExam dashboard](docs/screenshots/dashboard.png)

## What it does

- **Type before you see the answer.** Enter an English word, phrase or full translation; submit; then compare your wording with the reference and a word-level literal diff.
- **Separate local profiles.** On first launch, enter a learner’s name. Later, choose an existing name or type a new one. Each profile has its own progress, history, draft and daily plan.
- **A 14-day core, not a guessing game.** Today schedules due reviews first, then 8 new core items by default (6, 8, 10 or 12 can be chosen in the profile menu). The full library remains available for elective practice.
- **Track what actually happened.** Every submission stores your input, reference, self-rating, optional issue tag and time spent. History and coverage are per profile.
- **Writing bank — collect examples, then write your own.** On a revealed card choose *Save to Writing bank*; add your own sentence and an optional essay note. Device-shared: every profile in the same browser sees the same bank, and deleting a profile keeps it. You can also add an idea from scratch, then **Contribute to shared examples** to publish that sentence to the Cloudflare backend for other learners.
- **Backup and move.** Export one profile or all profiles as JSON. Import can create a new profile or merge into the current one, de-duplicating records by ID and replaying the schedule in time order.
- **Works offline after the first load.** A self-contained `index.html`, web manifest and service worker make the GitHub Pages site installable as a PWA. No CDN, remote font, analytics or API is requested at runtime.

The literal diff is deliberately **not** presented as an automatic semantic grader. A valid paraphrase can differ from the reference; the final “Not yet / Almost there / Got it” choice is yours. In conversation, a tutor can mark full-sentence output against the four error lenses below.

| Correct | Almost there | Not yet |
| --- | --- | --- |
| Meaning and form are both acceptable | Meaning is close, but precision or form needs work | Cannot produce it yet |

## Review flow

![Typed review and literal comparison](docs/screenshots/typed-review.png)

1. The card shows a Chinese prompt, or a Chinese sentence for full translation. The answer box is focused.
2. Type the English. Press **Enter** to check. **Shift+Enter** adds a line. Empty Enter is rejected; **Alt+Enter** means “show the answer because I am stuck”.
3. Your answer and the reference are kept side by side. The diff marks matching words, words present only in the reference and extra/changed words. Accepted variants and a usage note appear underneath.
4. After comparing, press **1** (Not yet), **2** (Almost there) or **3** (Got it). Before rating, **A/E/T/C/S/G** toggles the optional issue tags: word choice, preposition, tense, collocation, spelling, syntax.
5. **Ctrl+Z** undoes the last rating from inside the answer box; **U** does the same when the input is not focused. **Esc** saves and leaves. **?** opens the shortcut list.

On a phone the same flow uses the on-screen keyboard and large touch targets. After submitting, scroll to compare and tap a rating.

### Scheduling

- **Got it**: first success → 2 days; next success on a later day → 5 days; third success on a later day → mastered, next due in 10 days. Repeating it on the same day does not advance the streak.
- **Almost there**: lowers the streak by one, clears mastered status and returns in 1 day.
- **Not yet**: resets the streak, returns in 10 minutes and is appended to the end of the current session for a fresh typed attempt.

The schedule is rebuilt from the attempt log, so undo and merged imports cannot leave a stale due date behind.

## Writing bank

![Writing bank: a saved expression with a learner-written sentence](docs/screenshots/writing-bank.png)

When a phrase or example looks useful for an essay, press **☆ Save to Writing bank** on the revealed card (the star control is also in each Library row). Then open **Writing → Writing bank**, write your own sentence in *Your own sentence*, and optionally add a note about where you might use it in an essay. The bank marks each idea as **Draft** until a sentence is written, then **Sentence saved**.

- **Shared on this device:** entries live in a separate IndexedDB store, `writingBank`, with no profile ID. Alice, Bob and any other profile in the same browser/origin read and edit the same ideas. Deleting a profile does not delete the bank.
- **Not tied to a card:** *＋ New idea* lets you collect an expression from elsewhere, with an optional meaning and model example.
- **Find and filter:** search expressions, sentences, model examples or notes; filter *All / With my sentence / Drafts*. Delete an idea from the bank with confirmation.
- **Persistence and backup:** typing in a bank card autosaves locally. Single-profile and all-profile backups now include `writingBank` entries; importing merges them into the device-shared bank by ID, keeping the newer version. Like all other local data, the bank is shared only within the same browser profile and origin, not automatically between devices.

### Shared examples backend

![Writing bank with shared examples section](docs/screenshots/writing-bank-shared.png)

The lower **Shared examples** section on the Writing bank page is backed by **Cloudflare Pages Functions + D1** at <https://phrasexam-api.pages.dev>. Local ideas stay private on the device until you explicitly press **Contribute to shared examples** on a card that has your own sentence.

- **What becomes public:** only `expression`, `meaning` and your final `sentence`, plus server timestamps. Your essay note, original study history, answers and profile name are never sent.
- **Submit:** press *Contribute to shared examples*. The card becomes **Shared · up to date** and appears for other devices. The backend is anonymous; anyone who can open the site can read shared sentences, so do not submit personal information.
- **Edit or withdraw:** the server returns a private edit token once. It is stored only in your local Writing bank. If you change your sentence later, the button becomes *Update shared example*. **Withdraw from shared** removes the public copy using that token while keeping the local idea. Deleting the local idea does not withdraw the public copy; do it in that order if you want both gone.
- **Reliable retrying:** the browser retries interrupted requests and uses a client-generated id + edit token, so a retry after a lost response updates/reuses the same contribution instead of duplicating it. The edit token is included in a local backup; keep backups private.
- **Server-side limits:** expression ≤ 240 characters, meaning ≤ 300, sentence ≤ 1,200; non-empty expression and sentence; duplicate sentence+expression pairs return 409. Writes are limited to 8/minute and 60/hour per connection, using a salted hash of the Cloudflare connection IP for rate limiting. The backend stores no account, name, email or raw IP.

API surface (JSON; CORS allows the GitHub Pages origin and localhost development):

| Method | Path | Use |
| --- | --- | --- |
| `GET` | `/api/examples?limit=30&offset=0&q=keyword` | Public list/search; returns only public fields |
| `POST` | `/api/examples` | Create: `{ expression, meaning, sentence, id?, editToken? }` → returns public item and private edit token |
| `PUT` | `/api/examples/:id` | Update with `{ expression, meaning, sentence, editToken }` |
| `DELETE` | `/api/examples/:id` | Withdraw with `{ editToken }` |
| `GET` | `/health` | Service health |

The implementation is in [`cloudflare/worker.js`](cloudflare/worker.js), the D1 schema in [`cloudflare/schema.sql`](cloudflare/schema.sql), and the Pages Functions wrapper/config in [`cloudflare/pages/`](cloudflare/pages/). The Cloudflare API token is never stored in the repository, page or backup.

## Profiles, storage and privacy

![Mobile home](docs/screenshots/mobile-home.png)

- **Choose a profile**: press the profile chip at the top right to switch, create, rename or delete a profile. On a fresh tab or browser launch the chooser is shown. Reloading the same tab keeps the current profile.
- **Names are labels, not accounts.** There is no password or encryption. Anyone who can open the site in that browser can switch profiles and read their local data. Use separate browser profiles or OS accounts if you need stronger separation.
- **Where data lives**: IndexedDB database `phrasexam` (schema version 2) in the current browser profile and origin, with per-profile stores `profiles`, `attempts`, `sessions`, plus the device-shared `writingBank`. The catalog is embedded in the page. `https://garywangzh.github.io/PhrasExam/`, `http://localhost:...` and a local `file://` page are different origins with separate storage; use the HTTPS link for real progress.
- **Nothing is uploaded** by the app. Typed answers and history stay on that device. Desktop and phone do not sync automatically.
- **Moving between devices**: Profile menu → *Export this profile* on the old device → *Import backup* on the new device → *Create a new profile* or *Merge into current profile*. A merge unions records by ID and merges `writingBank` entries by ID (newer version wins); an unfinished session is not transferred. *Export all profiles* produces a multi-profile backup that imports as new profiles with an “(imported)” suffix when names collide.
- **Clearing site data or private browsing** removes local progress. Persistent storage is requested on first profile creation, but it is still wise to keep an exported backup before clearing browser data.

## What is inside

![Precision choice sets](docs/screenshots/precision-sets.png)

The generated catalog has **2,612 typed practice cards**:

| Practice type | Cards | Source / treatment |
| --- | ---: | --- |
| Prepositions | 1,355 | The supplied preposition book, entries 390–1744. Reconstructed from PDF word coordinates so each Chinese gloss sits with its own headword. |
| A–N / O–Z collocations | 911 | Two scanned three-column tables; OCR + visual page review, then row reconstruction and cross-source de-duplication (4 exact duplicates merged and all locations kept). |
| Editorial call-family supplement | 9 | Clearly marked additions, not source rows: call in / on / for / off / up / back / at / by / out. |
| Four-character phrases | 128 | 1121 handout (56 items) + 1128 handout, part 2 (55 items). Multi-blank items become one card per clearly paired blank; answers come from the supplied keys. |
| Sentence translation | 89 | 翻译·句式: tense, inversion, *it*, noun clauses, adverbial clauses and non-finites. Obvious errors in the supplied answers were corrected (see below). |
| Precision word choice | 120 | 21 editorial contrast sets built around the supplied vocabulary (6 candidates each). |

**The 14-day core has 125 items:** 31 prepositions, 30 collocations, 16 set phrases, 32 sentence translations and 16 precision choices. The **first diagnostic has 12 prompts** spanning these types. The remaining cards are available from Library or Review.

### Reference tables

- **Precision** — 21 groups with 120 candidates for paraphrasing and choosing the exact word: cause vs attribution, increase vs enhance, prevent vs hinder, important vs crucial, evidence vs suggestion, solve vs cope with, participate vs attend, provide vs offer, protect vs preserve, and more.
- **Topic sheets** — 8 sheets: tense/time adverbials; inversion and *it*; clauses and non-finites; core prepositions; core collocations; set phrases for writing; all 21 precision sets; the full 14-day core. Any sheet can be turned into typed practice or printed.
- **Patterns** — 117 translation sentence patterns from the scanned A–N (41) and O–Z (76) handbooks, with examples.
- **Set phrases** — the complete 111 four-character questions with cues and answers, in addition to the 128 practice cards.
- **Polysemy** — 95 words from the 1121 supplement (with examples) and 215 words from the 1205 Quick Lookup, grouped by the source’s difficulty labels. These are lookup entries rather than forced daily cards.
- **Phrase notes** — the 48 usage/contrast groups from 翻译·句式, including near-synonym patterns and example translations.
- **Everyday words** — 915 Chinese–English pairs across 20 topics such as clothing, food, housing, transport, health, education, work, nature, literature, media, politics/economics, military and law.

### Data boundaries and corrections

- The supplied **A–N** file covers sentence patterns and chunks through N; page 24 also contains a supplementary set of O-related chunks. The **O–Z** scan begins at O, but its final recovered word rows are through Y — no Z word rows were visible in the supplied PDF, so none were invented. Cross-file duplicates keep both source references.
- The scanned tables have no text layer. OCR was corrected page by page for structure and spot-checked visually; **OCR punctuation or a rare word can still be imperfect**. Low-confidence rows carry a visible note asking you to trust the source page. Original PDFs and raw OCR images are not published.
- The source answer keys contained a few obvious grammar/typo slips. They were corrected rather than copied; the overrides live in [`data/translation_corrections.json`](data/translation_corrections.json). The source forms remain recoverable from [`data/source/translation_drills.json`](data/source/translation_drills.json).
- For 生活化词汇, the worksheets have Chinese prompts and the answer key has English words only. They were aligned by the section headings and printed item numbers. **915 clear pairs** are included; 35 answer tokens that could not be paired/OCR-read reliably were omitted rather than guessed. The source alignment evidence is in [`data/source/life_report.json`](data/source/life_report.json).
- The preposition handout starts at entry 390 (`under control`) and its pages contain no `call` forms at all. The supplied excerpt does not include the earlier A–C portion where entries such as `call in` would normally sit, so **call in was not silently dropped and it is not a search failure**. Nine common `call` phrasal verbs were added as a clearly marked **Editorial supplement · call family** source — searchable in the Library, with an explicit “not in supplied PDF” reference and no claim to be source rows.

## How it is built

```text
index.html                  # single-file app: inline CSS + JS + 2,612-card catalog
manifest.webmanifest, sw.js # PWA shell, network-first HTML, offline fallback
icons/                      # application icons
src/                        # readable HTML shell, CSS and JavaScript source
data/
  catalog.json              # generated runtime catalog embedded by the build
  stats.json                # counts and coverage summary
  clusters.json             # editorial precision-choice content
  translation_corrections.json
  source/                   # reviewed JSON snapshots extracted from the handouts
cloudflare/
  worker.js                 # shared-examples API (also used by Pages Functions)
  schema.sql                # D1 tables for shared_examples + rate_events
  pages/                    # wrangler.toml, public notice page, Functions wrapper
tools/                      # extraction, OCR, assembly, validation and build scripts
tests/e2e_edge.py           # Microsoft Edge acceptance suite
docs/screenshots/           # images used above
```

Rebuild from the included reviewed snapshots and validate:

```powershell
python tools/build_catalog.py
python tools/build_app.py
python tools/validate_catalog.py
```

Run the browser acceptance test (installed Microsoft Edge required):

```powershell
python -m http.server 8765 --bind 127.0.0.1
# in a second terminal, from the repository root:
python tests/e2e_edge.py
```

The Edge test covers first-run naming, blank-Enter rejection, typed reveal, literal matching, cause tags, keyboard rating, Ctrl+Z undo, eight-item completion, scheduled/due state, reload persistence, history and coverage, all guide tabs, topic practice, library search, settings, download backup, two-profile isolation, merge de-duplication, import-as-new, delete, browser restart persistence, offline reload, the phone-sized layout and touch rating.

`tests/writing_bank.py` separately verifies saving from a card, autosaving a learner-written sentence and note, reload persistence, sharing the bank between Alice and Bob while keeping their study progress separate, adding a custom idea, backup/import of the shared bank, keeping the bank after profile deletion, and the five-tab phone layout. `tests/feedback_regression.py` verifies the precise-choice type banner and that `critical` is accepted for the genuine `crucial/critical` overlap with the distinction shown in the feedback.

`tests/shared_examples_e2e.py` exercises the real Cloudflare backend end to end: contribute, read from a second browser profile, update, withdraw, and cleanup. It uses the deployed API; run it against the local server or the live Pages URL:

```powershell
python tests/shared_examples_e2e.py
# or: $env:PHRASEXAM_URL='https://garywangzh.github.io/PhrasExam/'; python tests/shared_examples_e2e.py
```

Backend redeploy from `cloudflare/pages` (after setting `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment; do not commit either):

```powershell
npx wrangler pages deploy public --project-name phrasexam-api --branch main
```

## Notes on grading and ownership

The daily loop is meant to be paired with short typed spot checks in conversation: a first diagnostic, follow-ups focused on the issues you actually mark, and fresh-context sentences near the end. The app schedules and records; it does not pretend to be a semantic grader.

Source handouts and any teacher-provided originals remain the property of their authors. This repository contains reviewed derivatives for personal study; do not redistribute the underlying handouts as your own. The app was prepared from the files supplied in this workspace on 2026-12-25.
