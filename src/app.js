(() => {
  "use strict";

  const DATA = JSON.parse(document.getElementById("catalog").textContent);
  const CARDS = DATA.cards || [];
  const CARD_BY_ID = new Map(CARDS.map((card) => [card.id, card]));
  const SOURCES = DATA.sources || {};
  const GUIDES = DATA.guides || {};
  const LOOKUP = DATA.lookup || [];
  const DB_NAME = "phrasexam";
  const DB_VERSION = 2;
  const ACTIVE_SESSION_KEY = "phrasexam.activeSession";
  const SHARED_API_BASE = "https://phrasexam-api.pages.dev";

  const RATINGS = {
    1: { label: "Not yet", short: "Again", className: "again" },
    2: { label: "Almost there", short: "Close", className: "near" },
    3: { label: "Got it", short: "Correct", className: "good" },
  };
  const CAUSES = [
    { id: "word-choice", label: "Word choice", key: "a" },
    { id: "preposition", label: "Preposition", key: "e" },
    { id: "tense", label: "Tense", key: "t" },
    { id: "collocation", label: "Collocation", key: "c" },
    { id: "spelling", label: "Spelling", key: "s" },
    { id: "syntax", label: "Syntax", key: "g" },
  ];
  const CAUSE_BY_KEY = new Map(CAUSES.map((c) => [c.key, c.id]));
  const CAUSE_LABEL = new Map(CAUSES.map((c) => [c.id, c.label]));
  const TYPE_LABEL = {
    prep: "Preposition",
    chunk: "Collocation",
    fourchar: "Set phrase",
    translation: "Sentence translation",
    choice: "Precision choice",
  };
  const TYPE_SHORT = {
    prep: "Prep",
    chunk: "Chunk",
    fourchar: "Set phrase",
    translation: "Translation",
    choice: "Choice",
  };
  const TYPE_HELP = {
    prep: { kicker: "MEANING TO EXPRESS", instruction: "Write the English prepositional expression for this meaning." },
    chunk: { kicker: "MEANING TO EXPRESS", instruction: "Write the English collocation for this meaning." },
    fourchar: { kicker: "CHINESE SET PHRASE", instruction: "Complete the English expression from the Chinese context and cue." },
    translation: { kicker: "CHINESE SENTENCE", instruction: "Translate the Chinese sentence into English." },
    choice: { kicker: "MEANING TO EXPRESS", instruction: "Write the most precise word or phrase for this meaning." },
  };

  const state = {
    db: null,
    profiles: [],
    profile: null,
    attempts: [],
    cardStates: new Map(),
    session: null,
    bankEntries: [],
    bankQuery: "",
    bankFilter: "all",
    sharedExamples: [],
    sharedTotal: 0,
    sharedQuery: "",
    sharedStatus: "idle",
    sharedError: "",
    sharedSeq: 0,
    sharedLoadingMore: false,
    view: "home",
    guideTab: "clusters",
    historyTab: "log",
    libraryQuery: "",
    libraryType: "all",
    libraryLimit: 80,
    lastPlan: null,
    overlayReturnFocus: null,
  };

  // ---------------------------------------------------------------------------
  // Small utilities
  // ---------------------------------------------------------------------------

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function uid() {
    if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
    return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function randomHex(byteCount = 24) {
    return [...crypto.getRandomValues(new Uint8Array(byteCount))].map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function dateKey(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function timeShort(ts) {
    return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  }

  function dateLabel(key) {
    const today = dateKey(Date.now());
    const y = new Date();
    y.setDate(y.getDate() - 1);
    if (key === today) return "Today";
    if (key === dateKey(y.getTime())) return "Yesterday";
    const [, m, d] = key.split("-");
    return `${Number(d)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1]}`;
  }

  function relativeDue(ts) {
    const diff = ts - Date.now();
    if (diff <= 0) return "now";
    const mins = Math.round(diff / 60000);
    if (mins < 60) return `in ${Math.max(1, mins)} min`;
    const hours = Math.round(mins / 60);
    if (hours < 24) return `in ${hours} hr`;
    return `in ${Math.round(hours / 24)} d`;
  }

  function normalizeAnswer(value) {
    return String(value || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[’‘`]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[—–]/g, "-")
      .replace(/\s+/g, " ")
      .replace(/^[\s.,;:!?。，；：！？]+|[\s.,;:!?。，；：！？]+$/g, "")
      .trim();
  }

  function stripEndingPunctuation(value) {
    return String(value || "").trim().replace(/[.,;:!?。，；：！？]+$/, "").trim();
  }

  function plural(n, unit) {
    return `${n} ${unit}`;
  }

  function profileSettings() {
    if (!state.profile) return { newPerDay: 8, theme: "auto" };
    state.profile.settings ||= { newPerDay: 8, theme: "auto" };
    state.profile.settings.newPerDay ||= 8;
    state.profile.settings.theme ||= "auto";
    return state.profile.settings;
  }

  function safeFilePart(name) {
    return String(name || "profile").replace(/[\\/:*?"<>|]/g, "_").slice(0, 40);
  }

  let toastTimer = null;
  function toast(message, kind = "") {
    const el = document.getElementById("toast");
    el.textContent = message;
    el.className = "toast show " + kind;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.className = "toast";
    }, 2600);
  }

  // ---------------------------------------------------------------------------
  // IndexedDB
  // ---------------------------------------------------------------------------

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("profiles")) {
          db.createObjectStore("profiles", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("attempts")) {
          const attempts = db.createObjectStore("attempts", { keyPath: "key" });
          attempts.createIndex("profileId", "profileId", { unique: false });
        }
        if (!db.objectStoreNames.contains("sessions")) {
          db.createObjectStore("sessions", { keyPath: "profileId" });
        }
        if (!db.objectStoreNames.contains("writingBank")) {
          // Device-level on purpose: every local profile reads the same bank.
          db.createObjectStore("writingBank", { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not open IndexedDB"));
    });
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function transactionDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction failed"));
      tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction was aborted"));
    });
  }

  async function dbGetAll(store) {
    const tx = state.db.transaction(store, "readonly");
    return requestResult(tx.objectStore(store).getAll());
  }

  async function dbGet(store, key) {
    const tx = state.db.transaction(store, "readonly");
    return requestResult(tx.objectStore(store).get(key));
  }

  async function dbPut(store, value) {
    const tx = state.db.transaction(store, "readwrite");
    tx.objectStore(store).put(value);
    await transactionDone(tx);
  }

  async function dbDelete(store, key) {
    const tx = state.db.transaction(store, "readwrite");
    tx.objectStore(store).delete(key);
    await transactionDone(tx);
  }

  async function attemptsForProfile(profileId) {
    const tx = state.db.transaction("attempts", "readonly");
    return requestResult(tx.objectStore("attempts").index("profileId").getAll(profileId));
  }

  // ---------------------------------------------------------------------------
  // Scheduling. States are always a pure replay of the attempt log, so undoing
  // or merging imports cannot leave a stale interval behind.
  // ---------------------------------------------------------------------------

  async function rebuildStates() {
    const map = new Map();
    const sorted = [...state.attempts].sort((a, b) => a.ts - b.ts || String(a.id).localeCompare(String(b.id)));
    for (const attempt of sorted) {
      if (!CARD_BY_ID.has(attempt.cardId)) continue;
      let s = map.get(attempt.cardId);
      if (!s) {
        s = {
          cardId: attempt.cardId,
          attempts: 0,
          firstSeenAt: attempt.ts,
          lastAttemptAt: 0,
          lastRating: 0,
          streak: 0,
          mastered: false,
          dueAt: 0,
          lastCorrectDay: "",
          lapses: 0,
        };
      }
      s.attempts += 1;
      s.lastAttemptAt = attempt.ts;
      s.lastRating = attempt.rating;
      if (attempt.rating === 3) {
        const day = dateKey(attempt.ts);
        if (s.lastCorrectDay !== day) {
          s.streak = Math.min(3, s.streak + 1);
          s.lastCorrectDay = day;
          s.dueAt = attempt.ts + [0, 2, 5, 10][s.streak] * 86400000;
          s.mastered = s.streak >= 3;
        }
      } else if (attempt.rating === 2) {
        s.streak = Math.max(0, s.streak - 1);
        s.mastered = false;
        s.dueAt = attempt.ts + 86400000;
      } else {
        s.streak = 0;
        s.mastered = false;
        s.lapses += 1;
        s.dueAt = attempt.ts + 10 * 60000;
      }
      map.set(attempt.cardId, s);
    }
    state.cardStates = map;
    state.lastPlan = null;
  }

  function todaysNewCount() {
    const today = dateKey(Date.now());
    let count = 0;
    for (const s of state.cardStates.values()) {
      const card = CARD_BY_ID.get(s.cardId);
      if (card?.core && dateKey(s.firstSeenAt) === today) count += 1;
    }
    return count;
  }

  function getPlan() {
    const now = Date.now();
    const due = [...state.cardStates.values()]
      .filter((s) => s.dueAt <= now && CARD_BY_ID.has(s.cardId))
      .sort((a, b) => a.dueAt - b.dueAt)
      .map((s) => s.cardId);
    const settings = profileSettings();
    const done = todaysNewCount();
    const remaining = Math.max(0, settings.newPerDay - done);
    const fresh = CARDS.filter((c) => c.core && !state.cardStates.has(c.id))
      .sort((a, b) => (a.coreRank ?? 9999) - (b.coreRank ?? 9999))
      .slice(0, remaining)
      .map((c) => c.id);
    return { due, fresh, newDone: done, newRemaining: remaining, limit: settings.newPerDay };
  }

  // ---------------------------------------------------------------------------
  // Profiles
  // ---------------------------------------------------------------------------

  function cleanName(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function findProfileByName(name) {
    const normalized = cleanName(name).toLocaleLowerCase("zh-CN");
    return state.profiles.find((p) => cleanName(p.name).toLocaleLowerCase("zh-CN") === normalized);
  }

  function uniqueProfileName(base) {
    const root = cleanName(base).slice(0, 20) || "Imported profile";
    if (!findProfileByName(root)) return root;
    for (let i = 2; i < 100; i += 1) {
      const candidate = `${root} (imported${i > 2 ? " " + i : ""})`;
      if (!findProfileByName(candidate)) return candidate;
    }
    return `${root} (imported ${Date.now()})`;
  }

  async function createProfile(rawName) {
    const name = cleanName(rawName);
    if (!name) {
      toast("Enter a learner’s name first.");
      return null;
    }
    if ([...name].length > 24) {
      toast("Keep the name under 24 characters.");
      return null;
    }
    if (findProfileByName(name)) {
      toast("That profile already exists. Select it instead.");
      return null;
    }
    const now = Date.now();
    const profile = {
      id: uid(),
      name,
      createdAt: now,
      lastUsedAt: now,
      settings: { newPerDay: 8, theme: "auto" },
    };
    await dbPut("profiles", profile);
    state.profiles.push(profile);
    await enterProfile(profile.id, { fromChooser: true });
    await requestPersistentStorage();
    return profile;
  }

  async function requestPersistentStorage() {
    try {
      if (navigator.storage?.persist) await navigator.storage.persist();
    } catch {
      // A best-effort request; IndexedDB still works without the grant.
    }
  }

  async function enterProfile(profileId, options = {}) {
    const profile = state.profiles.find((p) => p.id === profileId);
    if (!profile) return;
    state.profile = profile;
    state.attempts = await attemptsForProfile(profileId);
    state.session = (await dbGet("sessions", profileId)) || null;
    await rebuildStates();
    profile.lastUsedAt = Date.now();
    await dbPut("profiles", profile);
    sessionStorage.setItem("phrasexam.profileId", profileId);
    applyTheme();
    closeOverlay();
    if (options.resumeSession && state.session) {
      state.view = "session";
      document.body.dataset.view = "session";
      renderSession();
    } else {
      if (options.fromChooser) sessionStorage.removeItem(ACTIVE_SESSION_KEY);
      state.view = "home";
      document.body.dataset.view = "home";
      renderChrome();
      renderHome();
    }
    window.scrollTo(0, 0);
  }

  function applyTheme() {
    const theme = profileSettings().theme || "auto";
    const prefersDark = globalThis.matchMedia?.("(prefers-color-scheme: dark)").matches;
    document.documentElement.dataset.theme = theme === "auto" ? (prefersDark ? "dark" : "light") : theme;
  }

  async function saveProfile() {
    if (!state.profile) return;
    state.profile.lastUsedAt = Date.now();
    await dbPut("profiles", state.profile);
  }

  async function saveSession() {
    if (!state.session || !state.profile) return;
    await dbPut("sessions", state.session);
  }

  async function deleteActiveProfile() {
    if (!state.profile) return;
    const name = state.profile.name;
    if (!window.confirm(`Delete all progress and settings for “${name}”?\nOther profiles and the Writing bank are unaffected. This cannot be undone.`)) return;
    const id = state.profile.id;
    for (const a of state.attempts) await dbDelete("attempts", a.key || `${id}|${a.id}`);
    await dbDelete("sessions", id);
    await dbDelete("profiles", id);
    state.profiles = state.profiles.filter((p) => p.id !== id);
    state.profile = null;
    state.attempts = [];
    state.session = null;
    state.cardStates = new Map();
    sessionStorage.removeItem("phrasexam.profileId");
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
    toast(`Deleted profile “${name}”.`);
    openChooser();
  }

  // ---------------------------------------------------------------------------
  // Overlay, chooser, profile menu
  // ---------------------------------------------------------------------------

  function closeOverlay() {
    const overlay = document.getElementById("overlay");
    overlay.hidden = true;
    overlay.innerHTML = "";
    document.body.classList.remove("overlay-open");
  }

  function openOverlay(html, options = {}) {
    const overlay = document.getElementById("overlay");
    overlay.innerHTML = `<div class="overlay-card ${options.wide ? "overlay-wide" : ""}" role="dialog" aria-modal="true" aria-label="${escapeHtml(options.label || "Dialog")}">${html}</div>`;
    overlay.hidden = false;
    document.body.classList.add("overlay-open");
    state.overlayReturnFocus = document.activeElement;
    requestAnimationFrame(() => {
      const target = overlay.querySelector("[data-autofocus]") || overlay.querySelector("button, input, select, [tabindex]");
      target?.focus();
    });
  }

  function openChooser() {
    const rows = state.profiles
      .slice()
      .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0))
      .map((p) => {
        const active = state.profile?.id === p.id;
        const initial = [...cleanName(p.name)][0]?.toUpperCase() || "?";
        return `<button type="button" class="profile-row ${active ? "is-current" : ""}" data-action="choose-profile" data-profile-id="${escapeHtml(p.id)}">
          <span class="profile-avatar" aria-hidden="true">${escapeHtml(initial)}</span>
          <span class="profile-row-text"><strong>${escapeHtml(p.name)}</strong><small>${active ? "Current · " : ""}Last used ${new Date(p.lastUsedAt || p.createdAt).toLocaleDateString("en-GB", { month: "short", day: "numeric" })}</small></span>
          <span class="profile-row-arrow" aria-hidden="true">→</span>
        </button>`;
      })
      .join("");
    const currentHint = state.profile ? `<button type="button" class="btn ghost small" data-action="close-overlay">Back to current profile</button>` : "";
    openOverlay(
      `<div class="chooser-head">
        <div><p class="eyebrow">LOCAL · THIS DEVICE ONLY</p><h2 id="chooserTitle">Choose a profile</h2><p class="subtle">Each learner keeps separate progress, history and drafts. Names are labels, not passwords.</p></div>
        ${currentHint}
      </div>
      <label class="field-label" for="profileNameInput">Enter a learner’s name to open or create a profile</label>
        <div class="name-entry"><input id="profileNameInput" class="input" type="text" maxlength="24" autocomplete="off" spellcheck="false" placeholder="e.g. Lin" aria-controls="profileList" data-autofocus aria-label="Profile name"><button type="button" class="btn primary" id="profileEnterBtn" data-action="profile-enter">Open</button></div>
      <p class="field-help" id="profileEntryHint">Type to filter. Press Enter to open or create.</p>
      <div class="profile-list" id="profileList" role="list" aria-label="Existing profiles">${rows || `<div class="empty-inline">No profiles yet. Type a name to create the first one.</div>`}</div>`,
      { wide: true, label: "Choose a profile" }
    );
    bindChooserInput();
  }

  function filteredProfiles(query) {
    const q = cleanName(query).toLocaleLowerCase("zh-CN");
    return state.profiles
      .slice()
      .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0))
      .filter((p) => !q || cleanName(p.name).toLocaleLowerCase("zh-CN").includes(q));
  }

  function updateChooserView() {
    const input = document.getElementById("profileNameInput");
    if (!input) return;
    const query = cleanName(input.value);
    const list = document.getElementById("profileList");
    const matches = filteredProfiles(query);
    const exact = findProfileByName(query);
    list.innerHTML =
      matches
        .map((p) => {
          const active = state.profile?.id === p.id;
          const initial = [...cleanName(p.name)][0]?.toUpperCase() || "?";
          return `<button type="button" class="profile-row ${active ? "is-current" : ""}" data-action="choose-profile" data-profile-id="${escapeHtml(p.id)}">
            <span class="profile-avatar" aria-hidden="true">${escapeHtml(initial)}</span>
            <span class="profile-row-text"><strong>${escapeHtml(p.name)}</strong><small>${active ? "Current · " : ""}Last used ${new Date(p.lastUsedAt || p.createdAt).toLocaleDateString("en-GB", { month: "short", day: "numeric" })}</small></span>
            <span class="profile-row-arrow" aria-hidden="true">→</span>
          </button>`;
        })
        .join("") || `<div class="empty-inline">${query ? `No profile matches “${escapeHtml(query)}”. Press Enter to create it.` : "No profiles yet. Type a name to create the first one."}</div>`;
    const btn = document.getElementById("profileEnterBtn");
    const hint = document.getElementById("profileEntryHint");
    if (exact) {
      btn.textContent = "Open profile";
      hint.textContent = `Open ${exact.name}’s profile.`;
    } else if (query) {
      btn.textContent = "Create & open";
      hint.textContent = `No profile named “${query}”. Press Enter to create it.`;
    } else {
      btn.textContent = "Open";
      hint.textContent = "Type to filter. Press Enter to open or create.";
    }
  }

  function bindChooserInput() {
    const input = document.getElementById("profileNameInput");
    if (!input) return;
    input.addEventListener("input", updateChooserView);
    input.addEventListener("keydown", async (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        await submitChooserName();
      } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const rows = [...document.querySelectorAll("#profileList .profile-row")];
        if (rows.length) {
          event.preventDefault();
          rows[event.key === "ArrowDown" ? 0 : rows.length - 1].focus();
        }
      }
    });
    input.focus();
  }

  async function submitChooserName() {
    const input = document.getElementById("profileNameInput");
    if (!input) return;
    const name = cleanName(input.value);
    if (!name) {
      toast("Enter a learner’s name first.");
      input.focus();
      return;
    }
    const existing = findProfileByName(name);
    if (existing) {
      await enterProfile(existing.id, { fromChooser: true });
    } else {
      await createProfile(name);
    }
  }

  function openProfileMenu() {
    if (!state.profile) return;
    const settings = profileSettings();
    const theme = settings.theme || "auto";
    openOverlay(
      `<div class="modal-head"><div><p class="eyebrow">CURRENT PROFILE</p><h2>${escapeHtml(state.profile.name)}</h2></div><button type="button" class="icon-btn" data-action="close-overlay" aria-label="Close">×</button></div>
      <div class="menu-actions">
        <button type="button" class="btn secondary" data-action="switch-profile">Switch / new profile</button>
        <button type="button" class="btn secondary" data-action="rename-profile">Rename</button>
        <button type="button" class="btn secondary" data-action="export-current">Export this profile</button>
      </div>
      <div class="settings-block"><h3>New items per day</h3><div class="segmented" role="group" aria-label="New items per day">${[6, 8, 10, 12]
        .map((n) => `<button type="button" class="${settings.newPerDay === n ? "active" : ""}" data-action="set-new-per-day" data-value="${n}">${n}</button>`)
        .join("")}</div><p class="field-help">Due reviews do not count against this limit. Choose 6 or 8 if typing is slow.</p></div>
      <div class="settings-block"><h3>Appearance</h3><div class="segmented" role="group" aria-label="Theme">${[
        ["auto", "Auto"],
        ["light", "Light"],
        ["dark", "Dark"],
      ]
        .map(([id, label]) => `<button type="button" class="${theme === id ? "active" : ""}" data-action="set-theme" data-value="${id}">${label}</button>`)
        .join("")}</div></div>
      <div class="settings-block"><h3>Backup &amp; migration</h3><div class="menu-actions"><button type="button" class="btn secondary" data-action="trigger-import">Import backup</button><button type="button" class="btn secondary" data-action="export-all">Export all profiles</button></div><p class="field-help">Progress lives only in this browser. Export before switching devices or browsers, then import there. Backup files are never uploaded automatically.</p></div>
      <div class="settings-block danger-block"><h3>Danger zone</h3><button type="button" class="btn danger-text" data-action="delete-profile">Delete this profile</button><p class="field-help">Deletes only the progress, history and drafts of “${escapeHtml(state.profile.name)}”. Other profiles and the shared Writing bank are unaffected.</p></div>`,
      { label: "Profile settings" }
    );
  }

  async function renameProfile() {
    if (!state.profile) return;
    const next = window.prompt("New profile name (up to 24 characters)", state.profile.name);
    if (next === null) return;
    const name = cleanName(next);
    if (!name || name === state.profile.name) return;
    if ([...name].length > 24) return toast("Keep the name under 24 characters.");
    const collision = findProfileByName(name);
    if (collision && collision.id !== state.profile.id) return toast("That profile name is already in use. Choose another.");
    state.profile.name = name;
    await saveProfile();
    toast("Profile renamed.");
    renderChrome();
    openProfileMenu();
  }

  // ---------------------------------------------------------------------------
  // Chrome and navigation
  // ---------------------------------------------------------------------------

  function renderChrome() {
    const chip = document.getElementById("profileChip");
    chip.innerHTML = state.profile
      ? `<span class="chip-avatar" aria-hidden="true">${escapeHtml([...state.profile.name][0]?.toUpperCase() || "?")}</span><span class="chip-name">${escapeHtml(state.profile.name)}</span><span class="chip-caret" aria-hidden="true">⌄</span>`
      : "Choose profile";
    document.querySelectorAll(".bottom-nav [data-nav]").forEach((btn) => {
      const active = btn.dataset.nav === state.view;
      btn.classList.toggle("active", active);
      if (active) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
    document.body.dataset.view = state.view;
    document.getElementById("app").classList.toggle("no-profile", !state.profile);
  }

  function navigate(view) {
    if (!state.profile) return openChooser();
    state.view = view;
    document.body.dataset.view = view;
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
    renderChrome();
    if (view === "home") renderHome();
    else if (view === "decks") renderDecks();
    else if (view === "library") renderLibrary();
    else if (view === "bank") renderBank();
    else if (view === "history") renderHistory();
    window.scrollTo(0, 0);
    document.getElementById("main").focus({ preventScroll: true });
  }

  function reviewShell(title, subtitle, activeTab, content) {
    const tabs = GUIDES.tabs || [];
    return `<div class="page review-page">
      <div class="page-heading"><div><p class="eyebrow">${escapeHtml(subtitle)}</p><h1>${escapeHtml(title)}</h1></div><button class="btn ghost small no-print" data-action="print-guide">Print this sheet</button></div>
      <div class="guide-tabs no-print" role="tablist" aria-label="Study sheet categories">${tabs
        .map((t) => `<button type="button" role="tab" aria-selected="${t.id === activeTab}" class="${t.id === activeTab ? "active" : ""}" data-action="guide-tab" data-tab="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>`)
        .join("")}</div>
      <div class="guide-body">${content}</div>
    </div>`;
  }

  function renderDecks() {
    const tab = state.guideTab;
    const content = renderGuideContent(tab);
    document.getElementById("main").innerHTML = reviewShell("Review", "Learn by meaning and usage. Then return to typing.", tab, content);
  }

  function renderGuideContent(tab) {
    if (tab === "clusters") return renderClustersGuide();
    if (tab === "topics") return renderTopicsGuide();
    if (tab === "patterns") return renderPatternsGuide();
    if (tab === "fourchar") return renderFourcharGuide();
    if (tab === "phrases") return renderPhraseGuide();
    if (tab === "polysemy") return renderPolysemyGuide();
    if (tab === "life") return renderLifeGuide();
    return "";
  }

  function renderClustersGuide() {
    const clusters = GUIDES.clusters || [];
    return `<div class="guide-intro"><strong>Choose the right word, not a synonym.</strong> For each set, compare the core meaning, emphasis, pattern and common misuse. Use <em>Practice this set</em> to turn the table into typed recall.</div>
      <div class="cluster-list">${clusters
        .map(
          (c, index) => `<details class="guide-card cluster-card" ${index === 0 ? "open" : ""}>
            <summary><span class="cluster-index">${String(index + 1).padStart(2, "0")}</span><span class="summary-text"><strong>${escapeHtml(c.title)}</strong><small>${escapeHtml(c.subtitle || c.intro || "")}</small></span><span class="chevron" aria-hidden="true">⌄</span></summary>
            <div class="cluster-inner">
              <p class="guide-lead">${escapeHtml(c.intro || "")}</p>
              <div class="candidate-grid">${(c.candidates || [])
                .map(
                  (cand) => `<article class="candidate"><div class="candidate-head"><h3>${escapeHtml(cand.word)}</h3><span>${escapeHtml(cand.gloss || "")}</span></div><p class="candidate-nuance">${escapeHtml(cand.nuance || "")}</p>${cand.pattern ? `<p class="candidate-pattern"><b>Pattern</b> ${escapeHtml(cand.pattern)}</p>` : ""}${cand.example ? `<p class="candidate-example">${escapeHtml(cand.example)}</p>` : ""}${cand.caution ? `<p class="candidate-caution"><b>Watch</b> ${escapeHtml(cand.caution)}</p>` : ""}</article>`
                )
                .join("")}</div>
              ${c.contrast ? `<p class="cluster-contrast"><b>In one line:</b> ${escapeHtml(c.contrast)}</p>` : ""}
              ${c.practiceIds?.length ? `<div class="cluster-foot"><span>${c.practiceIds.length} precision items</span><button type="button" class="btn primary small no-print" data-action="practice-ids" data-ids="${escapeHtml(c.practiceIds.join(","))}" data-title="${escapeHtml(c.title)}">Practice this set</button></div>` : ""}
            </div>
          </details>`
        )
        .join("")}</div>`;
  }

  function renderTopicsGuide() {
    const topics = GUIDES.syllabi || [];
    return `<div class="guide-intro"><strong>Topic sheets.</strong> Expand any sheet for a bilingual reference, or turn it into a typed session. Items marked “core” also enter the daily plan automatically.</div>
      ${topics
        .map((t) => {
          const cards = (t.cardIds || []).map((id) => CARD_BY_ID.get(id)).filter(Boolean);
          return `<details class="guide-card topic-card"><summary><span class="summary-text"><strong>${escapeHtml(t.title)}</strong><small>${escapeHtml(t.desc || "")}</small></span><span class="topic-count">${cards.length} items</span><span class="chevron" aria-hidden="true">⌄</span></summary>
            <div class="topic-inner"><div class="topic-tools no-print"><span>${cards.filter((c) => c.core).length} core · ${cards.length - cards.filter((c) => c.core).length} extended</span><button type="button" class="btn primary small" data-action="practice-ids" data-ids="${escapeHtml(cards.map((c) => c.id).join(","))}" data-title="${escapeHtml(t.title)}">Practice this sheet</button></div>
              <div class="recite-list">${cards
                .map((c, i) => `<details class="recite-row"><summary><span class="recite-no">${i + 1}</span><span class="recite-prompt">${escapeHtml(c.prompt)}</span><span class="recite-arrow" aria-hidden="true">⌄</span></summary><div class="recite-answer"><div class="recite-en">${escapeHtml(c.answers?.[0] || c.answer || "")}</div>${c.hint ? `<p class="field-help">Hint: ${escapeHtml(c.hint)}</p>` : ""}${c.contextZh ? `<p class="zh-context">${escapeHtml(c.contextZh)}</p>` : ""}${c.example ? `<p class="example-line">${escapeHtml(c.example)}</p>` : ""}${c.note ? `<p class="note-line">${escapeHtml(c.note)}</p>` : ""}</div></details>`)
                .join("")}</div>
            </div>
          </details>`;
        })
        .join("")}`;
  }

  function renderPatternsGuide() {
    const patterns = GUIDES.patterns || [];
    if (!patterns.length) return `<div class="empty-state">The sentence-pattern handbook is being prepared.</div>`;
    const groups = new Map();
    for (const p of patterns) {
      const letter = p.letter || "Other";
      if (!groups.has(letter)) groups.set(letter, []);
      groups.get(letter).push(p);
    }
    return `<div class="guide-intro"><strong>Translation patterns.</strong> Rules, structure cues and examples by letter. Open any row to read it. OCR spacing has been repaired where clear; consult the source page for doubtful punctuation.</div>
      <div class="pattern-groups">${[...groups.entries()]
        .map(([letter, items]) => `<section class="pattern-group"><h2 class="letter-heading">${escapeHtml(letter)}</h2>${items
          .map((p) => `<details class="guide-card pattern-card"><summary><span class="summary-text"><strong>${p.number ? p.number + ". " : ""}${escapeHtml(p.title)}</strong></span><span class="chevron" aria-hidden="true">⌄</span></summary><div class="pattern-body">${String(p.body || "")
            .split("\n")
            .map((line) => `<p>${escapeHtml(line)}</p>`)
            .join("")}</div></details>`)
          .join("")}</section>`)
        .join("")}</div>`;
  }

  function renderFourcharGuide() {
    const groups = GUIDES.fourchar || [];
    return `<div class="guide-intro"><strong>Four-character phrases.</strong> The two handouts are kept as two sets. Each entry preserves the Chinese context, cue, gapped English sentence and answer.</div>
      ${groups
        .map((g) => `<details class="guide-card source-details" ${g.id === groups[0]?.id ? "open" : ""}><summary><span class="summary-text"><strong>${escapeHtml(g.title)}</strong><small>${escapeHtml(g.desc || "")}</small></span><span class="topic-count">${g.items.length} items</span><span class="chevron" aria-hidden="true">⌄</span></summary><div class="fourchar-list">${g.items
          .map((it) => `<details class="recite-row fourchar-row"><summary><span class="recite-no">${it.no}</span><span class="recite-prompt"><b>${escapeHtml(it.title)}</b><small>${escapeHtml(it.prompt || "")}</small></span><span class="recite-arrow" aria-hidden="true">⌄</span></summary><div class="recite-answer"><div class="recite-en">${escapeHtml(it.answer || "")}</div>${it.cues?.length ? `<p class="field-help">Cue: ${escapeHtml(it.cues.join("; "))}</p>` : ""}${it.stem ? `<p class="example-line">${escapeHtml(it.stem)}</p>` : ""}${it.note ? `<p class="note-line">${escapeHtml(it.note)}</p>` : ""}</div></details>`)
          .join("")}</div></details>`)
        .join("")}`;
  }

  function renderPhraseGuide() {
    const notes = GUIDES.translationNotes || [];
    return `<div class="guide-intro"><strong>Phrase &amp; pattern notes.</strong> The source’s 48 groups of usage notes and examples. Focus on the near-synonym structures in brackets, contrasts and collocations.</div>
      <div class="phrase-list">${notes
        .map((n) => `<details class="guide-card phrase-card"><summary><span class="recite-no">${n.no}</span><span class="summary-text"><strong>${escapeHtml(n.title)}</strong></span><span class="chevron" aria-hidden="true">⌄</span></summary><div class="phrase-body">${String(n.raw || "")
          .split("\n")
          .slice(1)
          .map((line) => `<p>${escapeHtml(line)}</p>`)
          .join("")}</div></details>`)
        .join("")}</div>`;
  }

  function renderPolysemyGuide() {
    const p1121 = GUIDES.polysemy1121 || [];
    const q = GUIDES.quicklookup || [];
    return `<div class="guide-intro"><strong>Polysemy.</strong> Learn familiar words in new senses through real examples. This is a lookup table; typing every row is not required.</div>
      <h2 class="section-title">1121 supplement · exam senses with examples</h2>
      ${p1121
        .map((g) => `<section class="poly-block"><h3>${escapeHtml(g.name)}</h3><div class="poly-grid">${g.items
          .map((it) => `<details class="poly-item"><summary><span><b>${escapeHtml(it.word)}</b> <em>${escapeHtml(it.pos)}</em> ${escapeHtml((it.senses || []).join("；"))}</span><span class="chevron" aria-hidden="true">⌄</span></summary><div class="poly-body"><p class="example-line">${escapeHtml(it.examplesRaw || "")}</p></div></details>`)
          .join("")}</div></section>`)
        .join("")}
      <h2 class="section-title">1205 Quick Lookup · ${q.length} words</h2>
      ${["★★★", "★★", "★", "Medium", "Easy"]
        .map((level) => {
          const items = q.filter((x) => x.level === level);
          if (!items.length) return "";
          return `<section class="poly-block"><h3>${escapeHtml(level)} <small>${items.length} words</small></h3><div class="lookup-grid">${items
            .map((it) => `<div class="lookup-pill"><b>${escapeHtml(it.word)}</b><span>${escapeHtml(it.pos)}</span> ${escapeHtml(it.senses.join("；"))}</div>`)
            .join("")}</div></section>`;
        })
        .join("")}`;
  }

  function renderLifeGuide() {
    const groups = GUIDES.life || [];
    if (!groups.length) return `<div class="empty-state">The everyday vocabulary library is being prepared.</div>`;
    return `<div class="guide-intro"><strong>Everyday vocabulary by topic.</strong> Use a precise topic word instead of a vague all-purpose word. The source worksheets and answer key have been aligned into this bilingual list.</div>
      <div class="life-groups">${groups
        .map((g) => `<details class="guide-card"><summary><span class="summary-text"><strong>${escapeHtml(g.title)}</strong><small>${g.items.length} words</small></span><span class="chevron" aria-hidden="true">⌄</span></summary><div class="life-grid">${g.items
          .map((it) => `<div class="life-word"><b>${escapeHtml(it.en)}</b><span>${escapeHtml(it.zh || "")}</span></div>`)
          .join("")}</div></details>`)
        .join("")}</div>`;
  }

  // ---------------------------------------------------------------------------
  // Home
  // ---------------------------------------------------------------------------

  function progressPercent(part, total) {
    return total > 0 ? Math.round((part / total) * 100) : 0;
  }

  function tagStatsFor(cardList, tag) {
    let seen = 0;
    let mastered = 0;
    for (const c of cardList) {
      if (!c.tags?.includes(tag)) continue;
      const s = state.cardStates.get(c.id);
      if (s?.attempts) seen += 1;
      if (s?.mastered) mastered += 1;
    }
    return { seen, mastered, total: cardList.filter((c) => c.tags?.includes(tag)).length };
  }

  function renderHome() {
    if (!state.profile) return;
    const plan = getPlan();
    state.lastPlan = plan;
    const core = CARDS.filter((c) => c.core);
    const coreSeen = core.filter((c) => state.cardStates.has(c.id)).length;
    const coreMastered = core.filter((c) => state.cardStates.get(c.id)?.mastered).length;
    const allSeen = CARDS.filter((c) => state.cardStates.has(c.id)).length;
    const allMastered = CARDS.filter((c) => state.cardStates.get(c.id)?.mastered).length;
    const hasUnfinished = state.session && !state.session.finished;
    const hasFinished = state.session?.finished;
    const planIds = [...plan.due, ...plan.fresh];
    const errorTags = ["word-choice", "preposition", "tense", "collocation"];
    const stats = errorTags.map((tag) => ({ tag, ...tagStatsFor(core, tag) }));
    const doneToday = state.attempts.filter((a) => dateKey(a.ts) === dateKey(Date.now())).length;
    const totalDays = new Set(state.attempts.map((a) => dateKey(a.ts))).size;
    let primaryLabel;
    let primaryAction;
    let primaryDisabled = false;
    if (hasUnfinished) {
      primaryLabel = "Continue session";
      primaryAction = "continue-session";
    } else if (hasFinished) {
      primaryLabel = "View last session";
      primaryAction = "continue-session";
    } else if (planIds.length) {
      primaryLabel = "Start today’s review";
      primaryAction = "start-today";
    } else {
      primaryLabel = "Today’s plan is complete";
      primaryAction = "practice-extra";
    }
    const modeNote = hasUnfinished
      ? `${state.session.title} · ${Math.min(state.session.index + 1, state.session.queue.length)} of ${state.session.queue.length} in progress`
      : planIds.length
        ? `${plan.due.length} due first, then ${plan.fresh.length} new · reviews draw from everything you have practised`
        : doneToday
          ? "No reviews are due and today’s new-item limit is reached. Add a short weak-spot session for more practice."
          : "Nothing is due today. Take the first diagnostic, or choose a set from Review.";
    document.getElementById("main").innerHTML = `<div class="page home-page">
      <section class="hero-card">
        <div class="hero-copy"><p class="eyebrow">TODAY · ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", weekday: "long" }).toUpperCase()}</p><h1>Write first.<br>Check closely.</h1><p class="hero-sub">${escapeHtml(modeNote)}</p></div>
        <div class="hero-numbers" aria-label="Today at a glance"><div><strong>${plan.due.length}</strong><span>due</span></div><div><strong>${plan.newRemaining}</strong><span>new</span></div><div><strong>${doneToday}</strong><span>written</span></div></div>
        <div class="hero-actions"><button type="button" class="btn primary xl" data-action="${primaryAction}" ${primaryDisabled ? "disabled" : ""}>${escapeHtml(primaryLabel)} <kbd>Enter</kbd></button>${!hasUnfinished && !hasFinished && state.attempts.length === 0 && DATA.diagnosticIds?.length ? `<button type="button" class="btn secondary" data-action="start-diagnostic">Start with the diagnostic · ${DATA.diagnosticIds.length} prompts</button>` : ""}${hasFinished ? `<button type="button" class="btn secondary" data-action="discard-finished">Clear last result</button>` : ""}</div>
      </section>
      <section class="stat-strip" aria-label="Study coverage">
        <article class="stat-card main-stat"><span class="stat-label">14-DAY CORE</span><strong>${coreMastered}<small> / ${core.length}</small></strong><span class="stat-caption">Mastered · ${coreSeen} seen</span><div class="progress"><i style="width:${progressPercent(coreMastered, core.length)}%"></i></div></article>
        <article class="stat-card"><span class="stat-label">ALL PRACTICE ITEMS</span><strong>${allSeen}<small> / ${CARDS.length}</small></strong><span class="stat-caption">Seen · ${allMastered} mastered</span><div class="progress muted"><i style="width:${progressPercent(allSeen, CARDS.length)}%"></i></div></article>
        <article class="stat-card"><span class="stat-label">STUDY DAYS</span><strong>${totalDays}<small> ${totalDays === 1 ? "day" : "days"}</small></strong><span class="stat-caption">${totalDays ? "Days with at least one submission" : "Starts with your first typed answer"}</span></article>
      </section>
      <section class="section-block"><div class="section-head"><div><p class="eyebrow">FOUR LENSES ON THE CORE</p><h2>Where marks still slip</h2></div><span class="small-note">Seen / mastered</span></div>
        <div class="tag-stat-grid">${stats
          .map(({ tag, seen, mastered, total }) => `<article class="tag-stat"><div><b>${tag === "word-choice" ? "Word choice" : tag === "preposition" ? "Prepositions" : tag === "tense" ? "Tense control" : "Collocation"}</b><span>${mastered} / ${total}</span></div><div class="progress"><i style="width:${progressPercent(seen, total)}%"></i></div><small>${seen} seen · ${mastered} mastered</small></article>`)
          .join("")}</div>
      </section>
      <section class="section-block quick-links"><button type="button" class="quick-link" data-action="go-review"><span class="quick-icon">Aa</span><span><b>Review</b><small>Synonyms, tense, prepositions, set phrases</small></span><span aria-hidden="true">→</span></button><button type="button" class="quick-link" data-action="go-library"><span class="quick-icon">⌕</span><span><b>Search the library</b><small>${CARDS.length} practice items, with examples</small></span><span aria-hidden="true">→</span></button><button type="button" class="quick-link writing-link" data-action="go-bank"><span class="quick-icon">★</span><span><b>Writing bank</b><small>${state.bankEntries.length} saved ${state.bankEntries.length === 1 ? "idea" : "ideas"} · collect examples, write your own sentences</small></span><span aria-hidden="true">→</span></button><button type="button" class="quick-link" data-action="go-history"><span class="quick-icon">↺</span><span><b>History &amp; coverage</b><small>Revisit every answer, rating and issue</small></span><span aria-hidden="true">→</span></button></section>
      <p class="backup-hint">Progress is stored only in this browser. Before switching devices, open your name in the top corner and choose “Export this profile”.</p>
    </div>`;
  }

  // ---------------------------------------------------------------------------
  // Typed review sessions
  // ---------------------------------------------------------------------------

  function newCurrent() {
    return { input: "", revealed: false, skipped: false, causes: [], startedAt: Date.now() };
  }

  function sessionTitleForMode(mode, title) {
    if (mode === "diagnostic") return "Diagnostic";
    if (mode === "today") return "Today’s review";
    if (mode === "deck") return title || "Topic review";
    return "Single item";
  }

  async function beginSession(ids, title, mode = "deck") {
    const clean = [...new Set(ids)].filter((id) => CARD_BY_ID.has(id));
    if (!clean.length) return toast("There is nothing to practise here yet.");
    if (state.session && !state.session.finished) {
      if (!window.confirm("A session is still unfinished. Save it and start a new one? Its draft is kept, but the new session replaces it as the active one.")) return;
    }
    state.session = {
      id: uid(),
      profileId: state.profile.id,
      title: sessionTitleForMode(mode, title),
      mode,
      queue: clean,
      index: 0,
      current: newCurrent(),
      undo: null,
      lastAttemptId: null,
      finished: false,
      createdAt: Date.now(),
    };
    await saveSession();
    sessionStorage.setItem(ACTIVE_SESSION_KEY, "1");
    state.view = "session";
    document.body.dataset.view = "session";
    renderChrome();
    renderSession();
    window.scrollTo(0, 0);
  }

  function startToday() {
    const plan = getPlan();
    state.lastPlan = plan;
    return beginSession([...plan.due, ...plan.fresh], "Today’s review", "today");
  }

  function resumeSession() {
    if (!state.session) return startToday();
    state.view = "session";
    document.body.dataset.view = "session";
    sessionStorage.setItem(ACTIVE_SESSION_KEY, "1");
    renderChrome();
    renderSession();
    window.scrollTo(0, 0);
  }

  function practiceExtra() {
    const targets = [...state.cardStates.values()]
      .filter((s) => s.lastRating && s.lastRating < 3)
      .sort((a, b) => a.lastRating - b.lastRating || a.lastAttemptAt - b.lastAttemptAt)
      .slice(0, 12)
      .map((s) => s.cardId);
    const pool = targets.length >= 4 ? targets : CARDS.filter((c) => c.core && !state.cardStates.get(c.id)?.mastered).slice(0, 12).map((c) => c.id);
    return beginSession(pool, targets.length >= 4 ? "Weak-spot practice" : "Core practice", "extra");
  }

  function renderSession() {
    const s = state.session;
    if (!s) return navigate("home");
    if (s.finished) return renderFinished();
    if (!s.queue.length) return leaveSession();
    s.index = Math.max(0, Math.min(s.index, s.queue.length - 1));
    const card = CARD_BY_ID.get(s.queue[s.index]);
    if (!card) {
      s.queue.splice(s.index, 1);
      return renderSession();
    }
    const cur = s.current || (s.current = newCurrent());
    const pct = Math.round(((s.index + (cur.revealed ? 1 : 0)) / s.queue.length) * 100);
    document.getElementById("main").innerHTML = `<div class="session-page">
      <header class="session-top">
        <button type="button" class="icon-btn" data-action="leave-session" aria-label="Leave session and save">×</button>
        <div class="session-meta"><span class="session-title">${escapeHtml(s.title)}</span><span class="session-pos">${s.index + 1} / ${s.queue.length}</span></div>
        <button type="button" class="icon-btn" data-action="show-shortcuts" aria-label="Keyboard shortcuts">?</button>
        <div class="session-progress" aria-hidden="true"><i style="width:${pct}%"></i></div>
      </header>
      <div class="session-scroll">
        <article class="study-card type-${escapeHtml(card.type)}">
          <div class="card-topline"><span class="source-note">${escapeHtml(SOURCES[card.source]?.label || card.source || "")}</span></div>
          ${!cur.revealed ? renderAsk(card, cur) : renderReview(card, cur)}
        </article>
        <p class="session-footnote">${s.mode === "diagnostic" ? "No daily limit. Skip what you do not know and answer honestly." : "Write first, then check. Your rating only schedules the next review."}</p>
      </div>
    </div>`;
    bindAnswerInput(card, cur);
    if (!cur.revealed) requestAnimationFrame(() => document.getElementById("answerInput")?.focus({ preventScroll: true }));
  }

  function renderTypeBanner(card, compact = false) {
    const help = TYPE_HELP[card.type] || { instruction: "Write your English answer." };
    return `<div class="question-type type-${escapeHtml(card.type)} ${compact ? "compact" : ""}">
      <span class="qt-label">Question type</span>
      <strong class="qt-name">${escapeHtml(TYPE_LABEL[card.type] || card.type)}</strong>
      ${card.setTitle ? `<span class="qt-set">Set · ${escapeHtml(card.setTitle)}</span>` : ""}
      ${compact ? "" : `<p class="qt-instruction">${escapeHtml(help.instruction)}</p>`}
    </div>`;
  }

  function renderAsk(card, cur) {
    const isTranslation = card.type === "translation";
    const placeholder = isTranslation ? "Write your full translation…" : card.type === "choice" ? "Write the most precise English word…" : "Write the English expression…";
    return `${renderTypeBanner(card)}<div class="prompt-area">
        <p class="prompt-kicker">${escapeHtml(TYPE_HELP[card.type]?.kicker || "PROMPT")}</p>
        <h1 class="prompt-zh">${escapeHtml(card.prompt)}</h1>
        ${card.contextZh ? `<p class="context-zh">${escapeHtml(card.contextZh)}</p>` : ""}
        ${card.hint ? `<p class="hint-line"><span>Hint</span>${escapeHtml(card.hint)}</p>` : ""}
        ${card.stem ? `<p class="stem-line">${escapeHtml(card.stem)}</p>` : ""}
        ${card.promptExtra ? `<p class="prompt-extra">${escapeHtml(card.promptExtra)}</p>` : ""}
      </div>
      <div class="answer-area">
        <label class="sr-only" for="answerInput">Your English answer</label>
        <textarea id="answerInput" class="answer-input" rows="${isTranslation ? 4 : 2}" spellcheck="false" autocapitalize="off" autocomplete="off" placeholder="${placeholder}" aria-describedby="answerHelp">${escapeHtml(cur.input || "")}</textarea>
        <div id="answerError" class="answer-error" role="alert" hidden></div>
        <div class="answer-actions"><span class="kbd-hint"><kbd>Enter</kbd> to check <span class="desktop-only">· <kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line</span></span><button type="button" class="btn primary" data-action="submit-answer">Check answer</button></div>
        <button type="button" class="btn text-link" data-action="skip-answer">Not sure? Show the answer <span class="tiny">Alt+Enter</span></button>
        <p class="field-help" id="answerHelp">One attempt is enough. Write it first, then see what changed.</p>
      </div>`;
  }

  function renderReview(card, cur) {
    const reference = card.answers?.[0] || card.answer || "";
    const extraAnswers = [...new Set([...(card.answers || []), ...(card.variants || [])].filter((x) => x && x !== reference))];
    const matchedAnswer = !cur.skipped
      ? (card.answers || [card.answer]).find((a) => normalizeAnswer(a) === normalizeAnswer(cur.input))
      : null;
    const isExact = Boolean(matchedAnswer);
    const matchLabel = !isExact ? "Compare" : normalizeAnswer(matchedAnswer) === normalizeAnswer(reference) ? "Literal match" : "Accepted variant";
    const banked = bankEntryForCard(card.id);
    const diffHtml = cur.skipped ? `<div class="skipped-box">No answer given. Read the reference once; this item will return later in the session.</div>` : renderDiff(reference, cur.input || "");
    return `${renderTypeBanner(card, true)}<div class="prompt-area revealed-prompt"><p class="prompt-kicker">${escapeHtml(TYPE_HELP[card.type]?.kicker || "PROMPT")} · CHECK</p><h1 class="prompt-zh small">${escapeHtml(card.prompt)}</h1>${card.contextZh ? `<p class="context-zh">${escapeHtml(card.contextZh)}</p>` : ""}${card.hint ? `<p class="hint-line"><span>Hint</span>${escapeHtml(card.hint)}</p>` : ""}${card.stem ? `<p class="stem-line">${escapeHtml(card.stem)}</p>` : ""}</div>
      <section class="compare-block" aria-label="Your answer and the reference">
        <div class="answer-column mine"><div class="compare-label">YOUR ANSWER <span>${cur.skipped ? "BLANK" : "EDIT BEFORE RATING"}</span></div><div class="typed-answer ${cur.skipped ? "empty" : ""}">${cur.skipped ? "(blank)" : escapeHtml(cur.input || "")}</div></div>
        <div class="answer-column reference"><div class="compare-label"><span>REFERENCE</span><span class="match-pill ${isExact ? "ok" : ""}">${escapeHtml(matchLabel)}</span></div><div class="reference-answer">${escapeHtml(reference)}</div>${extraAnswers.length ? `<div class="variant-line"><b>Also accepted</b>${extraAnswers.map((x) => `<span>${escapeHtml(x)}</span>`).join("")}</div>` : ""}</div>
      </section>
      ${cur.skipped ? "" : `<section class="diff-block"><div class="compare-label"><span>LITERAL DIFF</span><span class="diff-legend"><i class="same"></i>same <i class="missing"></i>in reference <i class="extra"></i>extra / changed</span></div><div class="diff-text">${diffHtml}</div><p class="field-help">Compares wording only, not meaning. A valid paraphrase may differ here. Check sense, precision, preposition, tense and collocation yourself.</p></section>`}
      ${card.example ? `<div class="model-box"><span>EXAMPLE</span><p>${escapeHtml(card.example)}</p></div>` : ""}
      ${card.note ? `<div class="note-box"><span>USAGE / CONTRAST</span><p>${escapeHtml(card.note)}</p></div>` : ""}
      <div class="bank-save-row"><button type="button" class="bank-save-btn ${banked ? "saved" : ""}" data-action="${banked ? "open-bank-entry" : "bank-add"}" data-card-id="${escapeHtml(card.id)}" ${banked ? `data-entry-id="${escapeHtml(banked.id)}"` : ""}><span class="bank-star" aria-hidden="true">${banked ? "★" : "☆"}</span><span><b>${banked ? "Saved in Writing bank" : "Save to Writing bank"}</b><small>${banked ? "Open the shared bank and write your own sentence." : "Collect this expression, then write a sentence of your own."}</small></span></button></div>
      <section class="rating-block">
        <div class="cause-row"><span class="cause-label">Tag an issue (optional, for 1–2)</span><div class="cause-chips">${CAUSES.map((c) => `<button type="button" class="cause-chip ${cur.causes?.includes(c.id) ? "selected" : ""}" aria-pressed="${cur.causes?.includes(c.id) ? "true" : "false"}" data-action="toggle-cause" data-cause="${c.id}" title="Shortcut ${c.key}">${c.label}<kbd>${c.key}</kbd></button>`).join("")}</div></div>
        <p class="rating-question">After comparing, how did you do?</p>
        <div class="rating-actions">${[1, 2, 3].map((rating) => `<button type="button" class="btn rating-btn ${RATINGS[rating].className}" data-action="rate" data-rating="${rating}" data-autofocus="${rating === 3 ? "1" : ""}"><span class="rating-key">${rating}</span><span><b>${escapeHtml(RATINGS[rating].label)}</b><small>${rating === 1 ? "Returns later in this session" : rating === 2 ? "Again tomorrow" : "Schedule by interval"}</small></span></button>`).join("")}</div>
        <div class="review-secondary"><button type="button" class="btn text-link" data-action="edit-answer">Edit answer</button><button type="button" class="btn text-link" data-action="undo-last" ${sUndoAvailable() ? "" : "disabled"}>Undo last rating <kbd>Ctrl</kbd>+<kbd>Z</kbd></button></div>
      </section>`;
  }

  function sUndoAvailable() {
    return Boolean(state.session?.lastAttemptId && state.session?.undo);
  }

  function renderDiff(reference, typed) {
    const ref = tokenize(reference);
    const usr = tokenize(typed);
    const key = (t) => t.toLowerCase().replace(/[’‘]/g, "'");
    const n = ref.length;
    const m = usr.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        dp[i][j] = key(ref[i]) === key(usr[j]) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    const out = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (key(ref[i]) === key(usr[j])) {
        out.push(`<span class="same">${escapeHtml(ref[i])}</span>`);
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        out.push(`<span class="missing" title="In the reference">${escapeHtml(ref[i])}</span>`);
        i += 1;
      } else {
        out.push(`<span class="extra" title="Extra or changed in your answer">${escapeHtml(usr[j])}</span>`);
        j += 1;
      }
    }
    while (i < n) out.push(`<span class="missing" title="In the reference">${escapeHtml(ref[i++])}</span>`);
    while (j < m) out.push(`<span class="extra" title="Extra or changed in your answer">${escapeHtml(usr[j++])}</span>`);
    return out.join(" ");
  }

  function tokenize(value) {
    return String(value || "").match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu) || [];
  }

  function bindAnswerInput(card, cur) {
    const input = document.getElementById("answerInput");
    if (!input) return;
    input.addEventListener("input", () => {
      cur.input = input.value;
      document.getElementById("answerError").hidden = true;
      scheduleSessionSave();
    });
    input.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.altKey && event.key === "Enter") {
        event.preventDefault();
        submitCurrent(true);
      } else if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        submitCurrent(false);
      }
    });
  }

  let saveTimer = null;
  function scheduleSessionSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveSession().catch(() => {}), 250);
  }

  async function submitCurrent(skipped = false) {
    const s = state.session;
    if (!s || s.finished) return;
    const card = CARD_BY_ID.get(s.queue[s.index]);
    const cur = s.current;
    if (!cur || cur.revealed) return;
    if (!skipped && !String(cur.input || "").trim()) {
      const err = document.getElementById("answerError");
      if (err) {
        err.textContent = "Write something first. If you are completely stuck, choose “Not sure? Show the answer”.";
        err.hidden = false;
      }
      document.getElementById("answerInput")?.focus();
      return;
    }
    cur.skipped = Boolean(skipped);
    cur.revealed = true;
    cur.revealedAt = Date.now();
    await saveSession();
    renderSession();
  }

  function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
  }

  async function rateCurrent(rating) {
    const s = state.session;
    if (!s || s.finished || !s.current?.revealed) return;
    const card = CARD_BY_ID.get(s.queue[s.index]);
    const cur = s.current;
    const now = Date.now();
    const attempt = {
      id: uid(),
      profileId: state.profile.id,
      cardId: card.id,
      sessionId: s.id,
      ts: now,
      rating,
      response: String(cur.input || ""),
      skipped: Boolean(cur.skipped),
      causes: [...(cur.causes || [])],
      revealed: true,
      durationMs: Math.max(0, now - (cur.startedAt || now)),
      source: card.source,
      type: card.type,
    };
    attempt.key = `${state.profile.id}|${attempt.id}`;
    const snapshot = {
      queue: [...s.queue],
      index: s.index,
      current: cloneJson(cur),
      lastAttemptId: s.lastAttemptId || null,
    };
    await dbPut("attempts", attempt);
    state.attempts.push(attempt);
    await rebuildStates();
    s.undo = snapshot;
    s.lastAttemptId = attempt.id;
    if (rating === 1) s.queue.push(card.id);
    s.index += 1;
    if (s.index >= s.queue.length) {
      s.finished = true;
      s.finishedAt = now;
      s.current = newCurrent();
    } else {
      s.current = newCurrent();
    }
    await saveProfile();
    await saveSession();
    renderSession();
    window.scrollTo(0, 0);
    if (rating === 1) toast("Saved · this item returns later in the session.");
    else if (rating === 2) toast("Saved · revisit tomorrow.");
  }

  async function undoLast() {
    const s = state.session;
    if (!s?.lastAttemptId || !s.undo) return toast("There is no rating to undo in this session.");
    const id = s.lastAttemptId;
    const existing = state.attempts.find((a) => a.id === id);
    if (!existing) return toast("The record to undo was not found.");
    await dbDelete("attempts", `${state.profile.id}|${id}`);
    state.attempts = state.attempts.filter((a) => a.id !== id);
    await rebuildStates();
    const snap = s.undo;
    s.queue = snap.queue;
    s.index = snap.index;
    s.current = snap.current;
    s.finished = false;
    s.finishedAt = null;
    s.lastAttemptId = null;
    s.undo = null;
    await saveProfile();
    await saveSession();
    renderSession();
    toast("Last rating undone. Back to the item.");
  }

  function editAnswer() {
    const s = state.session;
    if (!s?.current) return;
    s.current.revealed = false;
    s.current.causes = [];
    s.current.startedAt = Date.now();
    saveSession();
    renderSession();
    requestAnimationFrame(() => {
      const input = document.getElementById("answerInput");
      if (input) {
        input.focus();
        const end = input.value.length;
        input.setSelectionRange(end, end);
      }
    });
  }

  function toggleCause(cause) {
    const s = state.session;
    if (!s?.current?.revealed || s.finished) return;
    const set = new Set(s.current.causes || []);
    if (set.has(cause)) set.delete(cause);
    else set.add(cause);
    s.current.causes = [...set];
    saveSession().catch(() => {});
    renderSession();
  }

  function renderFinished() {
    const s = state.session;
    if (!s) return navigate("home");
    const attempts = state.attempts.filter((a) => a.sessionId === s.id);
    const count = (r) => attempts.filter((a) => a.rating === r).length;
    const good = count(3);
    const near = count(2);
    const again = count(1);
    const unique = new Set(attempts.map((a) => a.cardId)).size;
    const causeCounts = new Map();
    for (const a of attempts) for (const c of a.causes || []) causeCounts.set(c, (causeCounts.get(c) || 0) + 1);
    document.getElementById("main").innerHTML = `<div class="finish-page"><div class="finish-card">
      <p class="eyebrow">SESSION COMPLETE</p><h1>You finished this round.</h1>
      <p class="finish-lead">${escapeHtml(s.title)} · ${attempts.length} submissions across ${unique} ${unique === 1 ? "item" : "items"}.</p>
      <div class="finish-stats"><div class="good"><strong>${good}</strong><span>Correct</span></div><div class="near"><strong>${near}</strong><span>Close</span></div><div class="again"><strong>${again}</strong><span>Not yet</span></div></div>
      ${causeCounts.size ? `<div class="finish-causes"><b>Issues marked this session</b>${[...causeCounts.entries()].sort((a, b) => b[1] - a[1]).map(([id, n]) => `<span>${escapeHtml(CAUSE_LABEL.get(id) || id)} ${n}</span>`).join("")}</div>` : ""}
      <p class="field-help">“Not yet” items are logged and return first. Tomorrow starts with what is due; the intervals widen only as each expression becomes automatic.</p>
      <div class="finish-actions"><button type="button" class="btn primary xl" data-action="finish-today">Back to Today <kbd>Enter</kbd></button><button type="button" class="btn secondary" data-action="undo-last" ${sUndoAvailable() ? "" : "disabled"}>Undo last rating</button></div>
      <button type="button" class="btn text-link" data-action="history-now">View this session’s log</button>
    </div></div>`;
  }

  async function finishSession() {
    const s = state.session;
    if (!s) return;
    await dbDelete("sessions", state.profile.id);
    state.session = null;
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
    state.view = "home";
    renderChrome();
    renderHome();
    window.scrollTo(0, 0);
  }

  function leaveSession() {
    if (state.session?.finished) return finishSession();
    state.view = "home";
    sessionStorage.removeItem(ACTIVE_SESSION_KEY);
    renderChrome();
    renderHome();
    window.scrollTo(0, 0);
  }

  // ---------------------------------------------------------------------------
  // Library
  // ---------------------------------------------------------------------------

  function libraryCards() {
    const query = state.libraryQuery.trim().toLocaleLowerCase("zh-CN");
    return CARDS.filter((c) => {
      if (state.libraryType !== "all" && c.type !== state.libraryType) return false;
      if (!query) return true;
      const haystack = [c.prompt, c.answer, ...(c.answers || []), c.contextZh, c.example, c.note, c.hint, ...(c.tags || [])].join("\n").toLocaleLowerCase("zh-CN");
      return haystack.includes(query);
    });
  }

  function libraryLookup() {
    const query = state.libraryQuery.trim().toLocaleLowerCase("zh-CN");
    if (!query || state.libraryType !== "all") return [];
    return LOOKUP.filter((x) => [x.title, x.body, ...(x.tags || [])].join("\n").toLocaleLowerCase("zh-CN").includes(query)).slice(0, 30);
  }

  function renderLibrary() {
    const types = ["all", "prep", "chunk", "fourchar", "translation", "choice"];
    document.getElementById("main").innerHTML = `<div class="page library-page">
      <div class="page-heading"><div><p class="eyebrow">FULL PRACTICE LIBRARY · ${CARDS.length} ITEMS</p><h1>Library</h1></div></div>
      <div class="library-search"><span aria-hidden="true">⌕</span><label class="sr-only" for="librarySearch">Search prompts, answers, examples or tags</label><input id="librarySearch" class="input" type="search" value="${escapeHtml(state.libraryQuery)}" placeholder="Search prompts, answers, examples or tags…" autocomplete="off"><button type="button" id="clearSearch" class="icon-btn" data-action="clear-search" aria-label="Clear search" ${state.libraryQuery ? "" : "hidden"}>×</button></div>
      <div class="filter-chips" role="group" aria-label="Filter by type">${types
        .map((type) => `<button type="button" class="filter-chip ${state.libraryType === type ? "active" : ""}" aria-pressed="${state.libraryType === type}" data-action="library-type" data-type="${type}">${type === "all" ? "All" : TYPE_LABEL[type]}<span>${type === "all" ? CARDS.length : CARDS.filter((c) => c.type === type).length}</span></button>`)
        .join("")}</div>
      <div id="librarySummary" class="library-summary"></div><div id="libraryList" class="library-list"></div>
    </div>`;
    const input = document.getElementById("librarySearch");
    input.addEventListener("input", () => {
      state.libraryQuery = input.value;
      state.libraryLimit = 80;
      document.getElementById("clearSearch").hidden = !input.value;
      renderLibraryList();
    });
    renderLibraryList();
  }

  function renderLibraryList() {
    const listEl = document.getElementById("libraryList");
    if (!listEl) return;
    const results = libraryCards();
    const lookup = libraryLookup();
    const visible = results.slice(0, state.libraryLimit);
    document.getElementById("librarySummary").textContent = state.libraryQuery.trim() || state.libraryType !== "all" ? `Found ${results.length} practice ${results.length === 1 ? "item" : "items"}${lookup.length ? ` · ${lookup.length} polysemy entries` : ""}` : `${CARDS.length} practice items. Search also checks polysemy.`;
    listEl.innerHTML = `${visible
      .map((c) => { const banked = bankEntryForCard(c.id); return `<details class="lib-item"><summary><span class="type-badge small">${escapeHtml(TYPE_SHORT[c.type] || c.type)}</span><span class="lib-prompt">${escapeHtml(c.prompt)}</span><span class="lib-answer">${escapeHtml(c.answers?.[0] || c.answer || "")}</span><span class="chevron" aria-hidden="true">⌄</span></summary><div class="lib-body"><div class="lib-main"><div class="reference-answer">${escapeHtml(c.answers?.[0] || c.answer || "")}</div>${(c.answers?.length > 1 || c.variants?.length) ? `<div class="variant-line"><b>Also accepted</b>${[...new Set([...(c.answers || []), ...(c.variants || [])])].map((a) => `<span>${escapeHtml(a)}</span>`).join("")}</div>` : ""}${c.contextZh ? `<p class="zh-context">${escapeHtml(c.contextZh)}</p>` : ""}${c.hint ? `<p class="field-help">Hint: ${escapeHtml(c.hint)}</p>` : ""}${c.example ? `<p class="example-line">${escapeHtml(c.example)}</p>` : ""}${c.note ? `<p class="note-line">${escapeHtml(c.note)}</p>` : ""}${c.sourceRef ? `<p class="source-ref">${escapeHtml(c.sourceRef)}</p>` : ""}</div><div class="lib-tools"><div class="lib-tags">${(c.tags || []).slice(0, 6).map((t) => `<span>${escapeHtml(t)}</span>`).join("")}</div><div class="lib-actions"><button type="button" class="bank-mini ${banked ? "saved" : ""}" data-action="${banked ? "open-bank-entry" : "bank-add"}" data-card-id="${escapeHtml(c.id)}" ${banked ? `data-entry-id="${escapeHtml(banked.id)}"` : ""}>${banked ? "★ Saved" : "☆ Save to bank"}</button><button type="button" class="btn primary small" data-action="practice-one" data-id="${escapeHtml(c.id)}">Practise this item</button></div></div></div></details>`; })
      .join("")}
      ${lookup.length ? `<h2 class="section-title">Polysemy lookup</h2>${lookup.map((x) => `<details class="lib-item lookup-item"><summary><span class="type-badge small">Senses</span><span class="lib-prompt">${escapeHtml(x.title)}</span><span class="lib-answer">${escapeHtml(x.subtitle || "")}</span><span class="chevron" aria-hidden="true">⌄</span></summary><div class="lib-body"><p class="note-line">${escapeHtml(x.body || "")}</p></div></details>`).join("")}` : ""}
      ${!visible.length && !lookup.length ? `<div class="empty-state"><strong>No results.</strong><span>Try a shorter Chinese or English keyword, or switch back to All.</span></div>` : ""}
      ${results.length > visible.length ? `<div class="load-more"><button type="button" class="btn secondary" data-action="more-library">Show 80 more (${results.length - visible.length} remaining)</button></div>` : ""}`;
  }

  function practiceIds(ids, title) {
    return beginSession(ids, title || "Topic review", "deck");
  }

  // ---------------------------------------------------------------------------
  // Writing bank: device-shared collection of good examples and own sentences
  // ---------------------------------------------------------------------------

  function bankEntryForCard(cardId) {
    return state.bankEntries.find((entry) => entry.cardId === cardId);
  }

  async function addCardToBank(cardId) {
    const card = CARD_BY_ID.get(cardId);
    if (!card) return;
    const existing = bankEntryForCard(cardId);
    if (existing) {
      openBankEntry(existing.id);
      return;
    }
    const now = Date.now();
    const entry = {
      id: uid(),
      cardId: card.id,
      expression: card.answers?.[0] || card.answer || card.prompt,
      meaning: card.prompt || "",
      example: card.example || "",
      contextZh: card.contextZh || "",
      sourceRef: card.sourceRef || "PhrasExam",
      tags: [...(card.tags || [])],
      sentence: "",
      note: "",
      createdAt: now,
      updatedAt: now,
    };
    await dbPut("writingBank", entry);
    state.bankEntries.push(entry);
    toast("Saved to Writing bank. Add your own sentence.", "success");
    if (state.view === "session") renderSession();
    else if (state.view === "library") renderLibraryList();
  }

  function openBankEntry(entryId) {
    navigate("bank");
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-bank-id="${CSS.escape(entryId)}"]`);
      if (!el) return;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
      el.classList.add("attention");
      el.querySelector("textarea")?.focus({ preventScroll: true });
      setTimeout(() => el.classList.remove("attention"), 1300);
    });
  }

  function openNewIdea() {
    openOverlay(
      `<div class="modal-head"><div><p class="eyebrow">WRITING BANK</p><h2>New writing idea</h2></div><button type="button" class="icon-btn" data-action="close-overlay" aria-label="Close">×</button></div>
      <p class="subtle">Keep an expression you want to use in an essay, then write a sentence of your own. It will be saved for every profile on this device.</p>
      <label class="field-label" for="ideaExpression">Expression or phrase to collect</label>
      <input id="ideaExpression" class="input" maxlength="240" autocomplete="off" placeholder="e.g. a growing number of" data-autofocus>
      <label class="field-label" for="ideaMeaning">Meaning / prompt <span class="optional-tag">optional</span></label>
      <input id="ideaMeaning" class="input" maxlength="300" autocomplete="off" placeholder="Chinese meaning or context">
      <label class="field-label" for="ideaExample">Model example <span class="optional-tag">optional</span></label>
      <textarea id="ideaExample" class="input bank-modal-textarea" rows="2" maxlength="1200" placeholder="The example that caught your attention"></textarea>
      <label class="field-label" for="ideaSentence">Your own sentence <span class="optional-tag">can finish later</span></label>
      <textarea id="ideaSentence" class="input bank-modal-textarea" rows="3" maxlength="1200" placeholder="Write your own sentence using the expression…"></textarea>
      <div id="ideaError" class="answer-error" role="alert" hidden></div>
      <div class="menu-actions"><button type="button" class="btn primary" data-action="create-bank-idea">Save to Writing bank</button><button type="button" class="btn secondary" data-action="close-overlay">Cancel</button></div>`,
      { label: "New writing idea", wide: true }
    );
  }

  async function createBankIdea() {
    const expression = document.getElementById("ideaExpression")?.value.trim() || "";
    if (!expression) {
      const error = document.getElementById("ideaError");
      error.textContent = "Add an expression or phrase first.";
      error.hidden = false;
      document.getElementById("ideaExpression")?.focus();
      return;
    }
    const now = Date.now();
    const entry = {
      id: uid(),
      cardId: "",
      expression: expression.slice(0, 240),
      meaning: (document.getElementById("ideaMeaning")?.value || "").trim().slice(0, 300),
      example: (document.getElementById("ideaExample")?.value || "").trim().slice(0, 1200),
      contextZh: "",
      sourceRef: "Custom writing idea",
      tags: ["custom"],
      sentence: (document.getElementById("ideaSentence")?.value || "").trim().slice(0, 1200),
      note: "",
      createdAt: now,
      updatedAt: now,
    };
    await dbPut("writingBank", entry);
    state.bankEntries.push(entry);
    closeOverlay();
    toast("Writing idea saved.", "success");
    navigate("bank");
    requestAnimationFrame(() => {
      const el = document.querySelector(`[data-bank-id="${CSS.escape(entry.id)}"]`);
      if (el) {
        el.scrollIntoView({ block: "center", behavior: "smooth" });
        el.classList.add("attention");
        setTimeout(() => el.classList.remove("attention"), 1300);
      }
    });
  }

  const bankSaveTimers = new Map();

  function updateBankField(target) {
    const entry = state.bankEntries.find((item) => item.id === target.dataset.bankId);
    if (!entry) return;
    const field = target.dataset.bankField;
    if (!["sentence", "note"].includes(field)) return;
    entry[field] = target.value;
    entry.updatedAt = Date.now();
    updateBankStatus(entry);
    clearTimeout(bankSaveTimers.get(entry.id));
    bankSaveTimers.set(
      entry.id,
      setTimeout(() => {
        bankSaveTimers.delete(entry.id);
        dbPut("writingBank", entry).catch((error) => toast("Could not save the writing idea: " + error.message, "error"));
      }, 220)
    );
  }

  function flushBankField(target) {
    const entry = state.bankEntries.find((item) => item.id === target.dataset.bankId);
    if (!entry) return;
    clearTimeout(bankSaveTimers.get(entry.id));
    bankSaveTimers.delete(entry.id);
    entry.updatedAt = Date.now();
    dbPut("writingBank", entry).catch(() => {});
  }

  function updateBankStatus(entry) {
    const status = document.getElementById(`bank-status-${entry.id}`);
    if (!status) return;
    const ready = Boolean(entry.sentence.trim());
    status.textContent = ready ? "Sentence saved" : "Draft · write your sentence";
    status.className = `bank-state ${ready ? "ready" : "draft"}`;
    updateShareState(entry);
  }

  async function deleteBankEntry(entryId) {
    const entry = state.bankEntries.find((item) => item.id === entryId);
    if (!entry) return;
    const label = String(entry.expression || "this writing idea").slice(0, 80);
    const sharedNote = entry.sharedId
      ? "\nIts public Shared example is separate and stays online unless you withdraw it first."
      : "";
    if (!window.confirm(`Delete “${label}” from Writing bank for every profile on this device?${sharedNote}`)) return;
    clearTimeout(bankSaveTimers.get(entryId));
    bankSaveTimers.delete(entryId);
    await dbDelete("writingBank", entryId);
    state.bankEntries = state.bankEntries.filter((item) => item.id !== entryId);
    toast("Writing idea deleted.");
    renderBank();
  }

  function bankMatches(entry, query, filter) {
    if (filter === "ready" && !entry.sentence.trim()) return false;
    if (filter === "drafts" && entry.sentence.trim()) return false;
    if (!query) return true;
    const haystack = [entry.expression, entry.meaning, entry.example, entry.contextZh, entry.sentence, entry.note, entry.sourceRef, ...(entry.tags || [])].join("\n").toLocaleLowerCase("zh-CN");
    return haystack.includes(query);
  }

  function renderBank() {
    const total = state.bankEntries.length;
    const ready = state.bankEntries.filter((entry) => entry.sentence.trim()).length;
    document.getElementById("main").innerHTML = `<div class="page bank-page">
      <div class="page-heading"><div><p class="eyebrow">LOCAL IDEAS · SHARED ACROSS THIS DEVICE’S PROFILES</p><h1>Writing bank</h1></div><button type="button" class="btn primary" data-action="new-bank-idea">＋ New idea</button></div>
      <div class="guide-intro"><strong>Good examples become your sentences.</strong> Save an expression, then write your own sentence in your private working bank. Every profile on this device shares these local ideas; deleting a profile does not delete them. When a sentence is ready, choose <em>Contribute to shared examples</em> to publish it below and help other learners.</div>
      <div class="bank-summary"><span><b>${total}</b> saved ${total === 1 ? "idea" : "ideas"}</span><span><b>${ready}</b> with my sentence</span><span><b>${total - ready}</b> still drafting</span></div>
      <div class="bank-toolbar"><div class="library-search"><span aria-hidden="true">⌕</span><label class="sr-only" for="bankSearch">Search saved expressions, sentences or notes</label><input id="bankSearch" class="input" type="search" value="${escapeHtml(state.bankQuery)}" placeholder="Search expressions, sentences or notes…" autocomplete="off"><button type="button" class="icon-btn" data-action="clear-bank-search" aria-label="Clear search" ${state.bankQuery ? "" : "hidden"}>×</button></div><div class="segmented" role="group" aria-label="Filter writing ideas"><button type="button" class="${state.bankFilter === "all" ? "active" : ""}" data-action="bank-filter" data-filter="all">All</button><button type="button" class="${state.bankFilter === "ready" ? "active" : ""}" data-action="bank-filter" data-filter="ready">With my sentence</button><button type="button" class="${state.bankFilter === "drafts" ? "active" : ""}" data-action="bank-filter" data-filter="drafts">Drafts</button></div></div>
      <div id="bankList" class="bank-list"></div>
      <section class="shared-section" aria-labelledby="shared-heading">
        <div class="shared-heading"><div><p class="eyebrow">COMMUNITY · FROM THE SHARED BACKEND</p><h2 id="shared-heading">Shared examples</h2><p class="subtle">Public, anonymous sentences contributed by learners. Only the expression, its meaning and the sentence are shared — your notes and study history stay local.</p></div><button type="button" class="btn ghost small" data-action="refresh-shared">Refresh</button></div>
        <div class="library-search shared-search"><span aria-hidden="true">⌕</span><label class="sr-only" for="sharedSearch">Search public shared examples</label><input id="sharedSearch" class="input" type="search" value="${escapeHtml(state.sharedQuery)}" placeholder="Search shared expressions, meanings or sentences…" autocomplete="off"><button type="button" id="clearSharedSearch" class="icon-btn" data-action="clear-shared-search" aria-label="Clear shared search" ${state.sharedQuery ? "" : "hidden"}>×</button></div>
        <div id="sharedList" class="shared-list"></div>
      </section>
    </div>`;
    const search = document.getElementById("bankSearch");
    search.addEventListener("input", () => {
      state.bankQuery = search.value;
      const clear = document.querySelector('[data-action="clear-bank-search"]');
      if (clear) clear.hidden = !search.value;
      renderBankList();
    });
    const sharedSearch = document.getElementById("sharedSearch");
    sharedSearch.addEventListener("input", () => {
      state.sharedQuery = sharedSearch.value;
      const clear = document.getElementById("clearSharedSearch");
      if (clear) clear.hidden = !sharedSearch.value;
      clearTimeout(sharedSearchTimer);
      sharedSearchTimer = setTimeout(() => loadSharedExamples(false), 320);
    });
    renderBankList();
    ensureSharedLoaded();
  }

  function renderBankList() {
    const list = document.getElementById("bankList");
    if (!list) return;
    const query = state.bankQuery.trim().toLocaleLowerCase("zh-CN");
    const entries = state.bankEntries
      .filter((entry) => bankMatches(entry, query, state.bankFilter))
      .slice()
      .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
    if (!entries.length) {
      const emptyTitle = state.bankEntries.length ? "No writing ideas match this view." : "No saved writing ideas yet.";
      const emptyText = state.bankEntries.length ? "Try another filter or clear the search." : "When an example catches your eye in a review card, choose “Save to Writing bank”. You can also add one from scratch.";
      list.innerHTML = `<div class="empty-state"><strong>${emptyTitle}</strong><span>${emptyText}</span>${state.bankEntries.length ? "" : `<button type="button" class="btn secondary" data-action="new-bank-idea">＋ Add a writing idea</button>`}</div>`;
      return;
    }
    list.innerHTML = entries
      .map((entry) => {
        const ready = Boolean(entry.sentence.trim());
        const managed = Boolean(entry.sharedId && entry.sharedToken);
        const pending = !managed && Boolean(entry.sharedPendingId && entry.sharedPendingToken);
        const dirty = managed && entry.sentence.trim() !== (entry.sharedSentence || "").trim();
        const shareLabel = !ready ? "Write a sentence to contribute" : !managed ? (pending ? "Retry contribution" : "Contribute to shared examples") : dirty ? "Update shared example" : "Shared · up to date";
        const sharedInfo = managed
          ? `Public · shared ${entry.sharedAt ? sharedDate(entry.sharedAt) : ""}${dirty ? " · local changes not shared yet" : ""}. Only the expression, meaning and sentence are public.`
          : pending
            ? "The last attempt was interrupted. Retry is safe and will not create a duplicate."
            : "Contribute only when ready. Only the expression, meaning and sentence become public; your notes stay local.";
        return `<article class="bank-card" data-bank-id="${escapeHtml(entry.id)}" id="bank-${escapeHtml(entry.id)}">
          <header class="bank-card-head"><div class="bank-idea"><p class="eyebrow">${entry.cardId ? "SAVED FROM YOUR LIBRARY" : "CUSTOM WRITING IDEA"}</p><h2>${escapeHtml(entry.expression || "Untitled expression")}</h2>${entry.meaning ? `<p class="bank-meaning">${escapeHtml(entry.meaning)}</p>` : ""}</div><span id="bank-status-${escapeHtml(entry.id)}" class="bank-state ${ready ? "ready" : "draft"}">${ready ? "Sentence saved" : "Draft · write your sentence"}</span></header>
          ${entry.example || entry.contextZh ? `<div class="bank-model"><span>MODEL</span><p>${escapeHtml(entry.example || entry.contextZh)}</p></div>` : ""}
          <div class="bank-editor">
            <label for="bank-sentence-${escapeHtml(entry.id)}">Your own sentence <small>Use the expression naturally; make the idea yours.</small></label>
            <textarea id="bank-sentence-${escapeHtml(entry.id)}" class="answer-input bank-sentence" rows="3" maxlength="1200" spellcheck="false" placeholder="Write your own sentence using this expression…" data-bank-field="sentence" data-bank-id="${escapeHtml(entry.id)}">${escapeHtml(entry.sentence || "")}</textarea>
            <label for="bank-note-${escapeHtml(entry.id)}">Note for your essay <small>Optional — where or how you might use it.</small></label>
            <textarea id="bank-note-${escapeHtml(entry.id)}" class="input bank-note" rows="2" maxlength="800" placeholder="Optional note…" data-bank-field="note" data-bank-id="${escapeHtml(entry.id)}">${escapeHtml(entry.note || "")}</textarea>
            <div class="bank-share-row">
              <button type="button" id="share-btn-${escapeHtml(entry.id)}" class="btn secondary small share-btn ${dirty ? "share-update" : ""}" data-action="contribute-bank-entry" data-bank-id="${escapeHtml(entry.id)}" ${!ready || (managed && !dirty) ? "disabled" : ""}>${shareLabel}</button>
              ${managed ? `<button type="button" class="btn text-link danger-link" data-action="withdraw-shared" data-bank-id="${escapeHtml(entry.id)}">Withdraw from shared</button>` : ""}
              <span class="share-note">${escapeHtml(sharedInfo)}</span>
            </div>
            <div class="bank-card-foot"><span class="bank-provenance">${escapeHtml(entry.sourceRef || "PhrasExam")} · ${new Date(entry.updatedAt || entry.createdAt || Date.now()).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}</span><button type="button" class="btn text-link danger-link" data-action="delete-bank-entry" data-bank-id="${escapeHtml(entry.id)}">Delete from bank</button></div>
          </div>
        </article>`;
      })
      .join("");
  }

  async function mergeWritingBank(importedEntries) {
    if (!Array.isArray(importedEntries) || !importedEntries.length) return 0;
    const byId = new Map(state.bankEntries.map((entry) => [entry.id, entry]));
    let changed = 0;
    for (const raw of importedEntries) {
      if (!raw || typeof raw.id !== "string" || typeof raw.expression !== "string" || !raw.expression.trim()) continue;
      const incoming = {
        id: raw.id,
        cardId: typeof raw.cardId === "string" ? raw.cardId : "",
        expression: raw.expression.slice(0, 240),
        meaning: typeof raw.meaning === "string" ? raw.meaning.slice(0, 300) : "",
        example: typeof raw.example === "string" ? raw.example.slice(0, 1200) : "",
        contextZh: typeof raw.contextZh === "string" ? raw.contextZh.slice(0, 1200) : "",
        sourceRef: typeof raw.sourceRef === "string" ? raw.sourceRef.slice(0, 300) : "Imported writing idea",
        tags: Array.isArray(raw.tags) ? raw.tags.filter((tag) => typeof tag === "string").slice(0, 20) : [],
        sentence: typeof raw.sentence === "string" ? raw.sentence.slice(0, 1200) : "",
        note: typeof raw.note === "string" ? raw.note.slice(0, 800) : "",
        sharedId: typeof raw.sharedId === "string" ? raw.sharedId.slice(0, 80) : "",
        sharedToken: typeof raw.sharedToken === "string" ? raw.sharedToken.slice(0, 160) : "",
        sharedSentence: typeof raw.sharedSentence === "string" ? raw.sharedSentence.slice(0, 1200) : "",
        sharedAt: Number.isFinite(raw.sharedAt) ? raw.sharedAt : 0,
        sharedPendingId: typeof raw.sharedPendingId === "string" ? raw.sharedPendingId.slice(0, 80) : "",
        sharedPendingToken: typeof raw.sharedPendingToken === "string" ? raw.sharedPendingToken.slice(0, 160) : "",
        createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now(),
        updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
      };
      const existing = byId.get(incoming.id);
      if (existing && (existing.updatedAt || 0) >= (incoming.updatedAt || 0)) continue;
      await dbPut("writingBank", incoming);
      byId.set(incoming.id, incoming);
      changed += 1;
    }
    state.bankEntries = [...byId.values()];
    return changed;
  }

  let sharedSearchTimer = null;

  async function sharedFetch(path, options = {}, attempts = 3) {
    let lastError = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch(`${SHARED_API_BASE}${path}`, { ...options, signal: controller.signal });
        clearTimeout(timer);
        if (response.status >= 500 && attempt < attempts - 1) {
          await new Promise((resolve) => setTimeout(resolve, 650 * (attempt + 1)));
          continue;
        }
        return response;
      } catch (error) {
        clearTimeout(timer);
        lastError = error;
        if (attempt < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 650 * (attempt + 1)));
      }
    }
    if (lastError?.name === "AbortError") throw new Error("The shared service timed out. Please try again.");
    throw lastError || new Error("Shared service could not be reached.");
  }

  async function loadSharedExamples(append = false) {
    const requestSeq = ++state.sharedSeq;
    if (append) {
      if (state.sharedLoadingMore || state.sharedStatus !== "ready") return;
      state.sharedLoadingMore = true;
    } else {
      state.sharedStatus = "loading";
      state.sharedLoadingMore = false;
    }
    state.sharedError = "";
    renderSharedList();
    const params = new URLSearchParams({ limit: "30", offset: String(append ? state.sharedExamples.length : 0) });
    if (state.sharedQuery.trim()) params.set("q", state.sharedQuery.trim());
    try {
      const response = await sharedFetch(`/api/examples?${params.toString()}`, { headers: { Accept: "application/json" } });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.error?.message || `Request failed (${response.status})`);
      if (requestSeq !== state.sharedSeq) return;
      const items = Array.isArray(payload.items) ? payload.items : [];
      state.sharedExamples = append ? [...state.sharedExamples, ...items] : items;
      state.sharedTotal = Number.isFinite(payload.total) ? payload.total : state.sharedExamples.length;
      state.sharedStatus = "ready";
      state.sharedLoadingMore = false;
      state.sharedError = "";
    } catch (error) {
      if (requestSeq !== state.sharedSeq) return;
      state.sharedLoadingMore = false;
      if (append) {
        state.sharedStatus = "ready";
        toast("Could not load more shared examples. Try Refresh.", "error");
      } else {
        state.sharedStatus = "error";
        state.sharedError = "Shared examples are unavailable right now. Your local Writing bank still works.";
      }
    }
    renderSharedList();
  }

  function ensureSharedLoaded() {
    if (state.sharedStatus === "idle") loadSharedExamples(false);
    else renderSharedList();
  }

  function sharedDate(ts) {
    return new Date(ts).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  }

  function renderSharedList() {
    const host = document.getElementById("sharedList");
    if (!host) return;
    if (state.sharedStatus === "idle") {
      host.innerHTML = "";
      return;
    }
    if (state.sharedStatus === "loading") {
      host.innerHTML = `<div class="shared-loading" role="status">Loading shared examples…</div>`;
      return;
    }
    if (state.sharedStatus === "error") {
      host.innerHTML = `<div class="shared-error"><p>${escapeHtml(state.sharedError)}</p><button type="button" class="btn secondary small" data-action="refresh-shared">Try again</button></div>`;
      return;
    }
    const items = state.sharedExamples;
    if (!items.length) {
      host.innerHTML = `<div class="empty-state"><strong>${state.sharedQuery.trim() ? "No shared examples match that search." : "No shared examples yet."}</strong><span>${state.sharedQuery.trim() ? "Try a shorter expression or clear the search." : "Write a sentence in your local bank and press “Contribute to shared examples”."}</span></div>`;
      return;
    }
    const mine = new Set(state.bankEntries.map((entry) => entry.sharedId).filter(Boolean));
    host.innerHTML = `${items
      .map(
        (item) => `<article class="shared-card" data-shared-id="${escapeHtml(item.id)}">
          <header class="shared-card-head"><span class="eyebrow">COMMUNITY EXAMPLE${mine.has(item.id) ? " · YOURS" : ""}</span><time datetime="${new Date(item.updatedAt || item.createdAt).toISOString()}">${sharedDate(item.updatedAt || item.createdAt)}</time></header>
          <h3>${escapeHtml(item.expression)}</h3>
          ${item.meaning ? `<p class="shared-meaning">${escapeHtml(item.meaning)}</p>` : ""}
          <blockquote class="shared-sentence">${escapeHtml(item.sentence)}</blockquote>
        </article>`
      )
      .join("")}
      <div class="shared-foot"><span>Showing ${items.length} of ${state.sharedTotal} shared ${state.sharedTotal === 1 ? "example" : "examples"}</span>${items.length < state.sharedTotal ? `<button type="button" class="btn secondary small" data-action="more-shared" ${state.sharedLoadingMore ? "disabled" : ""}>${state.sharedLoadingMore ? "Loading…" : "Show more"}</button>` : ""}</div>`;
  }

  function updateShareState(entry) {
    const button = document.getElementById(`share-btn-${entry.id}`);
    if (!button) return;
    const clean = Boolean(entry.sentence.trim());
    const managed = Boolean(entry.sharedId && entry.sharedToken);
    const pending = !managed && Boolean(entry.sharedPendingId && entry.sharedPendingToken);
    const dirty = managed && entry.sentence.trim() !== (entry.sharedSentence || "").trim();
    button.disabled = !clean || (managed && !dirty);
    button.textContent = !clean ? "Write a sentence to contribute" : !managed ? (pending ? "Retry contribution" : "Contribute to shared examples") : dirty ? "Update shared example" : "Shared · up to date";
    button.classList.toggle("share-update", dirty);
  }

  async function contributeBankEntry(entryId, trigger) {
    const entry = state.bankEntries.find((item) => item.id === entryId);
    if (!entry) return;
    if (!entry.sentence.trim()) {
      toast("Write your own sentence before contributing.");
      document.getElementById(`bank-sentence-${entryId}`)?.focus();
      return;
    }
    const updating = Boolean(entry.sharedId && entry.sharedToken);
    const sentence = entry.sentence.trim();
    if (updating && sentence === (entry.sharedSentence || "").trim()) {
      toast("This shared example is already up to date.");
      return;
    }
    if (!updating && !(entry.sharedPendingId && entry.sharedPendingToken)) {
      // Keep the id + edit key locally before the first request. A timed-out
      // request can then be retried safely without creating a duplicate.
      entry.sharedPendingId = uid();
      entry.sharedPendingToken = randomHex(24);
      entry.updatedAt = Date.now();
      await dbPut("writingBank", entry);
    }
    clearTimeout(bankSaveTimers.get(entry.id));
    bankSaveTimers.delete(entry.id);
    if (trigger) {
      trigger.disabled = true;
      trigger.textContent = updating ? "Updating…" : "Submitting…";
    }
    try {
      const payload = { expression: entry.expression, meaning: entry.meaning || "", sentence };
      let path;
      if (updating) {
        path = `/api/examples/${encodeURIComponent(entry.sharedId)}`;
        payload.editToken = entry.sharedToken;
      } else {
        path = "/api/examples";
        payload.id = entry.sharedPendingId;
        payload.editToken = entry.sharedPendingToken;
      }
      const response = await sharedFetch(path, {
        method: updating ? "PUT" : "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error?.message || `Request failed (${response.status})`);
      if (updating) {
        entry.sharedSentence = sentence;
        entry.sharedAt = Date.now();
      } else {
        entry.sharedId = data.item.id;
        entry.sharedToken = data.editToken || entry.sharedPendingToken;
        entry.sharedSentence = sentence;
        entry.sharedAt = Date.now();
        delete entry.sharedPendingId;
        delete entry.sharedPendingToken;
      }
      entry.updatedAt = Date.now();
      await dbPut("writingBank", entry);
      toast(updating ? "Shared example updated." : "Shared with the community. Thank you.", "success");
      renderBank();
      await loadSharedExamples(false);
    } catch (error) {
      toast("Could not share this sentence: " + (error?.message || "network error"), "error");
      renderBank();
    }
  }

  async function withdrawSharedEntry(entryId) {
    const entry = state.bankEntries.find((item) => item.id === entryId);
    if (!entry?.sharedId || !entry.sharedToken) return;
    if (!window.confirm("Withdraw this sentence from Shared examples? It will disappear from the public backend. Your local idea stays in your Writing bank.")) return;
    let removed = false;
    let alreadyGone = false;
    try {
      const response = await sharedFetch(`/api/examples/${encodeURIComponent(entry.sharedId)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ editToken: entry.sharedToken }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok && response.status !== 404) throw new Error(data?.error?.message || `Request failed (${response.status})`);
      removed = true;
      alreadyGone = response.status === 404;
    } catch (error) {
      // A DELETE may have reached the server even when every response was
      // lost. Check the public list before asking the learner to try again.
      try {
        const params = new URLSearchParams({ q: entry.expression, limit: "100" });
        const check = await sharedFetch(`/api/examples?${params.toString()}`, { headers: { Accept: "application/json" } });
        if (check.ok) {
          const payload = await check.json().catch(() => ({}));
          if (Array.isArray(payload.items) && !payload.items.some((item) => item.id === entry.sharedId)) {
            removed = true;
            alreadyGone = true;
          }
        }
      } catch {
        // The original error is the useful message below.
      }
      if (!removed) {
        toast("Could not withdraw the shared example: " + (error?.message || "network error"), "error");
        return;
      }
    }
    if (removed) {
      delete entry.sharedId;
      delete entry.sharedToken;
      delete entry.sharedSentence;
      delete entry.sharedAt;
      entry.updatedAt = Date.now();
      await dbPut("writingBank", entry);
      toast(alreadyGone ? "That contribution was already gone; the local link was cleared." : "Shared example withdrawn. Your local idea is still here.");
      renderBank();
      await loadSharedExamples(false);
    }
  }

  // ---------------------------------------------------------------------------
  // History and coverage
  // ---------------------------------------------------------------------------

  function renderHistory() {
    const tab = state.historyTab;
    document.getElementById("main").innerHTML = `<div class="page history-page"><div class="page-heading"><div><p class="eyebrow">${escapeHtml(state.profile.name).toUpperCase()} · LOCAL HISTORY</p><h1>History &amp; coverage</h1></div></div>
      <div class="segmented page-segments" role="group" aria-label="History view"><button type="button" class="${tab === "log" ? "active" : ""}" data-action="history-tab" data-tab="log">Activity</button><button type="button" class="${tab === "coverage" ? "active" : ""}" data-action="history-tab" data-tab="coverage">Coverage &amp; weak spots</button></div>
      <div class="history-body">${tab === "log" ? renderHistoryLog() : renderCoverage()}</div></div>`;
  }

  function renderHistoryLog() {
    const attempts = [...state.attempts].sort((a, b) => b.ts - a.ts);
    if (!attempts.length) return `<div class="empty-state"><strong>No attempts yet.</strong><span>Start a session and submit an answer. Your original response, rating and issue tags will be kept here.</span></div>`;
    const byDay = new Map();
    for (const a of attempts) {
      const key = dateKey(a.ts);
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(a);
    }
    return `<p class="field-help history-intro">${attempts.length} submissions. Each keeps the answer you typed and the reference. Undo is available only within the current session.</p>
      ${[...byDay.entries()]
        .map(([day, items]) => `<section class="history-day"><div class="day-heading"><h2>${escapeHtml(dateLabel(day))}</h2><span>${items.length} ${items.length === 1 ? "submission" : "submissions"}</span></div>${items
          .map((a) => {
            const card = CARD_BY_ID.get(a.cardId);
            const title = card?.prompt || a.cardId;
            const r = RATINGS[a.rating] || RATINGS[1];
            return `<details class="history-item"><summary><div class="history-summary-main"><span class="history-time">${timeShort(a.ts)}</span><span class="type-badge small">${escapeHtml(TYPE_SHORT[a.type] || a.type || "Practice")}</span><span class="history-prompt">${escapeHtml(title)}</span></div><div class="history-summary-side"><span class="rating-pill ${r.className}">${escapeHtml(r.short)}</span><span class="chevron" aria-hidden="true">⌄</span></div></summary><div class="history-detail"><div class="compare-mini"><div><span>YOUR ANSWER</span><p>${a.skipped || !a.response ? "(blank)" : escapeHtml(a.response)}</p></div><div><span>REFERENCE</span><p>${escapeHtml(card?.answers?.[0] || card?.answer || "(This item is no longer in the current library.)")}</p></div></div>${a.causes?.length ? `<div class="history-causes"><b>Issue</b>${a.causes.map((id) => `<span>${escapeHtml(CAUSE_LABEL.get(id) || id)}</span>`).join("")}</div>` : ""}<div class="history-meta">${Math.round((a.durationMs || 0) / 1000)}s · ${a.skipped ? "revealed" : "typed before reveal"}</div></div></details>`;
          })
          .join("")}</section>`)
        .join("")}`;
  }

  function renderCoverage() {
    const core = CARDS.filter((c) => c.core);
    const totalSeen = CARDS.filter((c) => state.cardStates.has(c.id)).length;
    const totalMastered = CARDS.filter((c) => state.cardStates.get(c.id)?.mastered).length;
    const coreSeen = core.filter((c) => state.cardStates.has(c.id)).length;
    const coreMastered = core.filter((c) => state.cardStates.get(c.id)?.mastered).length;
    const stats = ["word-choice", "preposition", "tense", "collocation", "syntax", "polysemy"].map((tag) => ({ tag, ...tagStatsFor(CARDS, tag) }));
    const causes = new Map(CAUSES.map((c) => [c.id, 0]));
    for (const a of state.attempts) for (const c of a.causes || []) if (causes.has(c)) causes.set(c, causes.get(c) + 1);
    const maxCause = Math.max(1, ...causes.values());
    const weak = [...state.cardStates.values()]
      .filter((s) => s.lastRating && s.lastRating < 3)
      .sort((a, b) => a.lastRating - b.lastRating || b.lastAttemptAt - a.lastAttemptAt)
      .slice(0, 12);
    return `<section class="coverage-hero"><div><span class="stat-label">14-DAY CORE</span><strong>${coreMastered}<small> / ${core.length} mastered</small></strong><div class="progress"><i style="width:${progressPercent(coreMastered, core.length)}%"></i></div><span class="stat-caption">${coreSeen} seen · ${progressPercent(coreSeen, core.length)}%</span></div><div><span class="stat-label">ALL PRACTICE ITEMS</span><strong>${totalMastered}<small> / ${CARDS.length} mastered</small></strong><div class="progress muted"><i style="width:${progressPercent(totalSeen, CARDS.length)}%"></i></div><span class="stat-caption">${totalSeen} seen · ${progressPercent(totalSeen, CARDS.length)}%</span></div></section>
      <section class="section-block"><div class="section-head"><div><p class="eyebrow">BY PRACTICE TAG</p><h2>Coverage</h2></div></div><div class="coverage-rows">${stats
        .map(({ tag, total, seen, mastered }) => `<div class="coverage-row"><div><b>${escapeHtml(tagLabel(tag))}</b><span>${seen} / ${total} seen · ${mastered} mastered</span></div><div class="progress"><i style="width:${progressPercent(seen, total)}%"></i></div></div>`)
        .join("")}</div></section>
      <section class="section-block"><div class="section-head"><div><p class="eyebrow">ISSUES YOU TAGGED</p><h2>Where to watch</h2></div></div><div class="cause-bars">${CAUSES.map((c) => `<div class="cause-bar"><span>${escapeHtml(c.label)}</span><div class="progress"><i style="width:${Math.round((causes.get(c.id) / maxCause) * 100)}%"></i></div><b>${causes.get(c.id)}</b></div>`).join("")}</div><p class="field-help">Recorded only when you rate 1 or 2. An untagged answer may still need work; review feedback fills this gap.</p></section>
      <section class="section-block"><div class="section-head"><div><p class="eyebrow">NOT YET SECURE</p><h2>Bring these back first</h2></div><span class="small-note">By last rating</span></div>${weak.length ? `<div class="weak-list">${weak.map((s) => {
        const c = CARD_BY_ID.get(s.cardId);
        const r = RATINGS[s.lastRating];
        return `<div class="weak-row"><span class="rating-pill ${r.className}">${escapeHtml(r.short)}</span><span class="weak-prompt">${escapeHtml(c?.prompt || s.cardId)}</span><span class="weak-due">${s.mastered ? "mastered" : relativeDue(s.dueAt)}</span></div>`;
      }).join("")}</div>` : `<div class="empty-inline">No items rated 1 or 2 yet.</div>`}</section>`;
  }

  function tagLabel(tag) {
    return (
      {
        "word-choice": "Word choice / polysemy",
        word: "Word choice",
        preposition: "Preposition",
        tense: "Tense & agreement",
        collocation: "Collocation",
        syntax: "Syntax / patterns",
        polysemy: "Polysemy",
        fourchar: "Set phrase",
        translation: "Sentence translation",
      }[tag] || tag
    );
  }

  // ---------------------------------------------------------------------------
  // Backup, import, shortcuts
  // ---------------------------------------------------------------------------

  function buildBackup(profile, attempts) {
    return {
      schema: "phrasexam-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      profile: { name: profile.name, createdAt: profile.createdAt, settings: profile.settings || {} },
      attempts: attempts.map((a) => ({ ...a, profileId: undefined, key: undefined })),
      writingBank: state.bankEntries.map((entry) => ({ ...entry })),
    };
  }

  function downloadJson(filename, value) {
    const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function exportCurrent() {
    if (!state.profile) return;
    const payload = buildBackup(state.profile, state.attempts);
    const stamp = dateKey(Date.now());
    downloadJson(`PhrasExam-${safeFilePart(state.profile.name)}-${stamp}.json`, payload);
    toast("Backup for this profile downloaded.", "success");
  }

  async function exportAll() {
    const profiles = [];
    for (const p of state.profiles) {
      profiles.push({ id: p.id, name: p.name, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt, settings: p.settings || {}, attempts: (await attemptsForProfile(p.id)).map((a) => ({ ...a, profileId: undefined, key: undefined })) });
    }
    downloadJson(`PhrasExam-all-profiles-${dateKey(Date.now())}.json`, { schema: "phrasexam-all-backup", version: 1, exportedAt: new Date().toISOString(), profiles, writingBank: state.bankEntries.map((entry) => ({ ...entry })) });
    toast("All profiles exported.", "success");
  }

  function triggerImport() {
    const input = document.getElementById("fileInput");
    input.value = "";
    input.click();
  }

  function validAttempt(a) {
    return a && typeof a.id === "string" && typeof a.cardId === "string" && Number.isFinite(a.ts) && [1, 2, 3].includes(a.rating) && CARD_BY_ID.has(a.cardId);
  }

  function normalizeImportedAttempts(list) {
    return (Array.isArray(list) ? list : []).filter(validAttempt).map((a) => ({
      id: a.id,
      profileId: undefined,
      cardId: a.cardId,
      sessionId: typeof a.sessionId === "string" ? a.sessionId : "",
      ts: Number(a.ts),
      rating: a.rating,
      response: typeof a.response === "string" ? a.response.slice(0, 5000) : "",
      skipped: Boolean(a.skipped),
      causes: Array.isArray(a.causes) ? a.causes.filter((c) => CAUSE_LABEL.has(c)) : [],
      revealed: true,
      durationMs: Number.isFinite(a.durationMs) ? Math.max(0, a.durationMs) : 0,
      source: typeof a.source === "string" ? a.source : CARD_BY_ID.get(a.cardId)?.source || "",
      type: typeof a.type === "string" ? a.type : CARD_BY_ID.get(a.cardId)?.type || "",
    }));
  }

  function parseImport(text) {
    let obj;
    try {
      obj = JSON.parse(text);
    } catch {
      throw new Error("This is not a valid JSON backup file.");
    }
    if (!obj || ![1].includes(obj.version)) throw new Error("This backup version is not supported.");
    if (obj.schema === "phrasexam-backup" && Array.isArray(obj.attempts)) {
      return { kind: "single", obj, attempts: normalizeImportedAttempts(obj.attempts), bankEntries: Array.isArray(obj.writingBank) ? obj.writingBank : [] };
    }
    if (obj.schema === "phrasexam-all-backup" && Array.isArray(obj.profiles)) {
      const profiles = obj.profiles.map((p) => ({ ...p, attempts: normalizeImportedAttempts(p.attempts) }));
      return { kind: "all", obj, profiles, bankEntries: Array.isArray(obj.writingBank) ? obj.writingBank : [] };
    }
    throw new Error("This backup file could not be recognised.");
  }

  let pendingImport = null;

  async function handleImportFile(file) {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) return showImportError("The backup is larger than 20 MB. Check that you selected the right file.");
    try {
      const parsedText = parseImport(await file.text());
      pendingImport = parsedText;
      if (parsedText.kind === "single") {
        const p = parsedText.obj.profile || {};
        const name = cleanName(p.name) || "Imported profile";
        openOverlay(`<div class="modal-head"><div><p class="eyebrow">IMPORT BACKUP</p><h2>${escapeHtml(name)}</h2></div></div><p class="subtle">This file contains ${parsedText.attempts.length} valid attempt records${parsedText.bankEntries.length ? ` and ${parsedText.bankEntries.length} Writing bank ${parsedText.bankEntries.length === 1 ? "idea" : "ideas"}` : ""}. Choose how to save them:</p><div class="menu-actions vertical"><button type="button" class="btn primary" data-action="import-new">Create a new profile</button><button type="button" class="btn secondary" data-action="import-merge" ${state.profile ? "" : "disabled"}>Merge into current profile${state.profile ? ` (${escapeHtml(state.profile.name)})` : ""}</button><button type="button" class="btn text-link" data-action="cancel-import">Cancel</button></div><p class="field-help">Merging de-duplicates attempts by record ID and replays item states in time order. Writing bank ideas are merged into the device-shared bank by ID, keeping the newer version. An unfinished session is left untouched.</p>`, { label: "Import backup" });
      } else {
        const attempts = parsedText.profiles.reduce((sum, p) => sum + p.attempts.length, 0);
        openOverlay(`<div class="modal-head"><div><p class="eyebrow">IMPORT ALL PROFILES</p><h2>${parsedText.profiles.length} profiles</h2></div></div><p class="subtle">${attempts} valid attempts${parsedText.bankEntries.length ? ` and ${parsedText.bankEntries.length} shared Writing bank ${parsedText.bankEntries.length === 1 ? "idea" : "ideas"}` : ""} in total. Each profile will be imported as a new one; duplicate names receive an “(imported)” suffix. Bank ideas are merged into this device’s shared bank.</p><div class="menu-actions"><button type="button" class="btn primary" data-action="import-all">Import all as new profiles</button><button type="button" class="btn text-link" data-action="cancel-import">Cancel</button></div>`, { label: "Import all profiles" });
      }
    } catch (error) {
      showImportError(error.message || "Could not read the backup.");
    }
  }

  function showImportError(message) {
    openOverlay(`<div class="modal-head"><div><p class="eyebrow">IMPORT FAILED</p><h2>No data was changed</h2></div></div><p class="subtle">${escapeHtml(message)}</p><div class="menu-actions"><button type="button" class="btn primary" data-action="trigger-import">Choose another file</button><button type="button" class="btn secondary" data-action="close-overlay">Close</button></div>`, { label: "Import failed" });
  }

  async function importAsNew(parsed) {
    const p = parsed.obj.profile || {};
    const name = uniqueProfileName(cleanName(p.name) || "Imported profile");
    const now = Date.now();
    const profile = { id: uid(), name, createdAt: p.createdAt || now, lastUsedAt: now, settings: { newPerDay: [6, 8, 10, 12].includes(p.settings?.newPerDay) ? p.settings.newPerDay : 8, theme: ["auto", "light", "dark"].includes(p.settings?.theme) ? p.settings.theme : "auto" } };
    await dbPut("profiles", profile);
    state.profiles.push(profile);
    for (const a of parsed.attempts) {
      await dbPut("attempts", { ...a, id: a.id, key: `${profile.id}|${a.id}`, profileId: profile.id });
    }
    await mergeWritingBank(parsed.bankEntries);
    pendingImport = null;
    closeOverlay();
    await enterProfile(profile.id, { fromChooser: true });
    toast(`Imported as “${name}”.`, "success");
  }

  async function importMerge(parsed) {
    if (!state.profile) return;
    const existing = new Map(state.attempts.map((a) => [a.id, a]));
    let added = 0;
    for (const a of parsed.attempts) {
      if (existing.has(a.id)) continue;
      await dbPut("attempts", { ...a, key: `${state.profile.id}|${a.id}`, profileId: state.profile.id });
      existing.set(a.id, a);
      added += 1;
    }
    state.attempts = await attemptsForProfile(state.profile.id);
    await rebuildStates();
    await mergeWritingBank(parsed.bankEntries);
    pendingImport = null;
    closeOverlay();
    renderChrome();
    renderHome();
    toast(`Merged ${added} new ${added === 1 ? "record" : "records"}.`, "success");
  }

  async function importAll(parsed) {
    let count = 0;
    let records = 0;
    for (const p of parsed.profiles) {
    const name = uniqueProfileName(cleanName(p.name) || "Imported profile");
      const now = Date.now();
      const profile = { id: uid(), name, createdAt: p.createdAt || now, lastUsedAt: now, settings: { newPerDay: [6, 8, 10, 12].includes(p.settings?.newPerDay) ? p.settings.newPerDay : 8, theme: ["auto", "light", "dark"].includes(p.settings?.theme) ? p.settings.theme : "auto" } };
      await dbPut("profiles", profile);
      state.profiles.push(profile);
      for (const a of p.attempts) {
        await dbPut("attempts", { ...a, key: `${profile.id}|${a.id}`, profileId: profile.id });
        records += 1;
      }
      count += 1;
    }
    await mergeWritingBank(parsed.bankEntries);
    pendingImport = null;
    closeOverlay();
    toast(`Imported ${count} ${count === 1 ? "profile" : "profiles"} and ${records} ${records === 1 ? "record" : "records"}.`, "success");
    openChooser();
  }

  function showShortcuts() {
    openOverlay(`<div class="modal-head"><div><p class="eyebrow">KEYBOARD</p><h2>Review shortcuts</h2></div><button type="button" class="icon-btn" data-action="close-overlay" aria-label="Close">×</button></div><div class="shortcut-table"><div><kbd>Enter</kbd><span>Check your answer; start the next round from a result page</span></div><div><kbd>Alt</kbd> + <kbd>Enter</kbd><span>Reveal the answer when you are stuck</span></div><div><kbd>Shift</kbd> + <kbd>Enter</kbd><span>New line inside the answer box</span></div><div><kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd><span>After checking: Not yet / Almost there / Got it</span></div><div><kbd>A</kbd> <kbd>E</kbd> <kbd>T</kbd> <kbd>C</kbd> <kbd>S</kbd> <kbd>G</kbd><span>Tag an issue: word choice / preposition / tense / collocation / spelling / syntax</span></div><div><kbd>Ctrl</kbd> + <kbd>Z</kbd><span>Undo the last rating and return to the item (works in the answer box too)</span></div><div><kbd>Esc</kbd><span>Save and leave the session</span></div><div><kbd>?</kbd><span>Show this help</span></div></div>`, { label: "Keyboard shortcuts" });
  }

  // ---------------------------------------------------------------------------
  // Event dispatch
  // ---------------------------------------------------------------------------

  document.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    const action = target.dataset.action;
    try {
      switch (action) {
        case "close-overlay":
          closeOverlay();
          break;
        case "profile-enter":
          await submitChooserName();
          break;
        case "choose-profile":
          await enterProfile(target.dataset.profileId, { fromChooser: true });
          break;
        case "profile-menu":
          openProfileMenu();
          break;
        case "switch-profile":
          closeOverlay();
          openChooser();
          break;
        case "rename-profile":
          await renameProfile();
          break;
        case "delete-profile":
          await deleteActiveProfile();
          break;
        case "export-current":
          exportCurrent();
          break;
        case "export-all":
          await exportAll();
          break;
        case "trigger-import":
          triggerImport();
          break;
        case "cancel-import":
          pendingImport = null;
          closeOverlay();
          break;
        case "import-new":
          if (pendingImport?.kind === "single") await importAsNew(pendingImport);
          break;
        case "import-merge":
          if (pendingImport?.kind === "single") await importMerge(pendingImport);
          break;
        case "import-all":
          if (pendingImport?.kind === "all") await importAll(pendingImport);
          break;
        case "set-new-per-day": {
          const n = Number(target.dataset.value);
          if ([6, 8, 10, 12].includes(n)) {
            profileSettings().newPerDay = n;
            await saveProfile();
            openProfileMenu();
            toast(`Daily new-item limit set to ${n}.`);
          }
          break;
        }
        case "set-theme": {
          const value = target.dataset.value;
          if (["auto", "light", "dark"].includes(value)) {
            profileSettings().theme = value;
            await saveProfile();
            applyTheme();
            openProfileMenu();
          }
          break;
        }
        case "nav":
          navigate(target.dataset.nav);
          break;
        case "go-review":
          navigate("decks");
          break;
        case "go-library":
          navigate("library");
          break;
        case "go-bank":
          navigate("bank");
          break;
        case "go-history":
          state.historyTab = "log";
          navigate("history");
          break;
        case "start-today":
          await startToday();
          break;
        case "start-diagnostic":
          await beginSession(DATA.diagnosticIds || [], "Diagnostic", "diagnostic");
          break;
        case "continue-session":
          resumeSession();
          break;
        case "practice-extra":
          await practiceExtra();
          break;
        case "discard-finished":
          await finishSession();
          break;
        case "submit-answer":
          await submitCurrent(false);
          break;
        case "skip-answer":
          await submitCurrent(true);
          break;
        case "edit-answer":
          editAnswer();
          break;
        case "rate":
          await rateCurrent(Number(target.dataset.rating));
          break;
        case "undo-last":
          await undoLast();
          break;
        case "toggle-cause":
          toggleCause(target.dataset.cause);
          break;
        case "leave-session":
          leaveSession();
          break;
        case "finish-today":
          await finishSession();
          break;
        case "show-shortcuts":
          showShortcuts();
          break;
        case "history-now":
          state.historyTab = "log";
          await finishSession();
          navigate("history");
          break;
        case "guide-tab":
          state.guideTab = target.dataset.tab;
          renderDecks();
          window.scrollTo(0, 0);
          break;
        case "practice-ids": {
          const ids = String(target.dataset.ids || "").split(",").filter(Boolean);
          await practiceIds(ids, target.dataset.title || "Topic review");
          break;
        }
        case "practice-one":
          await beginSession([target.dataset.id], "Single item", "single");
          break;
        case "library-type":
          state.libraryType = target.dataset.type;
          state.libraryLimit = 80;
          renderLibrary();
          break;
        case "clear-search":
          state.libraryQuery = "";
          state.libraryLimit = 80;
          renderLibrary();
          document.getElementById("librarySearch")?.focus();
          break;
        case "more-library":
          state.libraryLimit += 80;
          renderLibraryList();
          break;
        case "history-tab":
          state.historyTab = target.dataset.tab;
          renderHistory();
          window.scrollTo(0, 0);
          break;
        case "bank-add":
          await addCardToBank(target.dataset.cardId);
          break;
        case "open-bank-entry":
          openBankEntry(target.dataset.entryId || bankEntryForCard(target.dataset.cardId)?.id);
          break;
        case "new-bank-idea":
          openNewIdea();
          break;
        case "create-bank-idea":
          await createBankIdea();
          break;
        case "delete-bank-entry":
          await deleteBankEntry(target.dataset.bankId);
          break;
        case "bank-filter":
          state.bankFilter = target.dataset.filter || "all";
          renderBank();
          break;
        case "clear-bank-search": {
          state.bankQuery = "";
          renderBank();
          document.getElementById("bankSearch")?.focus();
          break;
        }
        case "contribute-bank-entry":
          await contributeBankEntry(target.dataset.bankId, target);
          break;
        case "withdraw-shared":
          await withdrawSharedEntry(target.dataset.bankId);
          break;
        case "refresh-shared":
          await loadSharedExamples(false);
          break;
        case "more-shared":
          await loadSharedExamples(true);
          break;
        case "clear-shared-search": {
          state.sharedQuery = "";
          renderBank();
          await loadSharedExamples(false);
          document.getElementById("sharedSearch")?.focus();
          break;
        }
        case "print-guide":
          window.print();
          break;
        default:
          break;
      }
    } catch (error) {
      console.error(error);
      toast("Action did not finish: " + (error?.message || "unknown error"), "error");
    }
  });

  document.getElementById("profileChip").addEventListener("click", () => {
    if (!state.profile) openChooser();
    else openProfileMenu();
  });

  document.querySelectorAll(".bottom-nav [data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => navigate(btn.dataset.nav));
  });

  document.getElementById("fileInput").addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    if (file) await handleImportFile(file);
  });

  document.addEventListener("input", (event) => {
    const target = event.target.closest?.("[data-bank-field]");
    if (target) updateBankField(target);
  });

  document.addEventListener("focusout", (event) => {
    const target = event.target.closest?.("[data-bank-field]");
    if (target) flushBankField(target);
  });

  document.addEventListener("keydown", async (event) => {
    const key = event.key;
    const target = event.target;
    const tag = target?.tagName || "";
    const isTyping = tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable || event.isComposing || event.keyCode === 229;
    const overlay = document.getElementById("overlay");

    if (!overlay.hidden) {
      if (key === "Escape") {
        event.preventDefault();
        if (pendingImport) pendingImport = null;
        closeOverlay();
      }
      return;
    }

    if (state.view === "session" && state.session) {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && key.toLowerCase() === "z" && sUndoAvailable()) {
        event.preventDefault();
        await undoLast();
        return;
      }
      if (isTyping) {
        if (key === "Escape") {
          event.preventDefault();
          target.blur();
          leaveSession();
        }
        return;
      }
      if (key === "Escape") {
        event.preventDefault();
        leaveSession();
        return;
      }
      if (key === "?") {
        event.preventDefault();
        showShortcuts();
        return;
      }
      if (key.toLowerCase() === "u" && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        await undoLast();
        return;
      }
      if (state.session.finished) {
        if (key === "Enter") {
          event.preventDefault();
          await finishSession();
        }
        return;
      }
      if (state.session.current?.revealed) {
        if (["1", "2", "3"].includes(key)) {
          event.preventDefault();
          await rateCurrent(Number(key));
          return;
        }
        const cause = CAUSE_BY_KEY.get(key.toLowerCase());
        if (cause && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          toggleCause(cause);
          return;
        }
      }
      return;
    }

    if (state.view === "home" && state.profile && !isTyping && key === "Enter") {
      event.preventDefault();
      if (state.session) resumeSession();
      else if (getPlan().due.length + getPlan().fresh.length) await startToday();
      else await practiceExtra();
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      const overlay = document.getElementById("overlay");
      if (!overlay.hidden) {
        pendingImport = null;
        closeOverlay();
        state.overlayReturnFocus?.focus?.();
      }
    }
  });

  if (globalThis.matchMedia) {
    const query = matchMedia("(prefers-color-scheme: dark)");
    query.addEventListener?.("change", () => {
      if ((profileSettings().theme || "auto") === "auto") applyTheme();
    });
  }

  window.addEventListener("beforeprint", () => {
    const closed = [...document.querySelectorAll("details:not([open])")];
    for (const d of closed) d.setAttribute("data-print-opened", "1");
    closed.forEach((d) => d.setAttribute("open", ""));
  });
  window.addEventListener("afterprint", () => {
    document.querySelectorAll("details[data-print-opened]").forEach((d) => {
      d.removeAttribute("open");
      d.removeAttribute("data-print-opened");
    });
  });

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  async function boot() {
    try {
      state.db = await openDatabase();
      state.profiles = await dbGetAll("profiles");
      state.bankEntries = await dbGetAll("writingBank");
    } catch (error) {
      document.getElementById("main").innerHTML = `<div class="page"><div class="empty-state"><strong>Could not open local storage.</strong><span>Make sure private browsing is not blocking storage. Error: ${escapeHtml(error.message || error)}</span></div></div>`;
      return;
    }
    renderChrome();
    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // Offline caching is an enhancement; the local database still works without it.
      });
    }
    if (!state.profiles.length) {
      state.view = "home";
      document.getElementById("main").innerHTML = `<div class="page boot-empty"><div class="empty-state"><strong>Create a local profile first.</strong><span>Enter a learner’s name. Progress, history and drafts stay inside that profile.</span></div></div>`;
      openChooser();
      return;
    }
    const remembered = sessionStorage.getItem("phrasexam.profileId");
    if (remembered && state.profiles.some((p) => p.id === remembered)) {
      await enterProfile(remembered, { resumeSession: sessionStorage.getItem(ACTIVE_SESSION_KEY) === "1" });
    } else {
      openChooser();
    }
  }

  // Read-only automation hooks. Production state remains in IndexedDB.
  window.PhrasExam = {
    ready: null,
    data: DATA,
    getState: () => ({ profiles: state.profiles.map((p) => ({ id: p.id, name: p.name, settings: p.settings })), profileId: state.profile?.id || null, view: state.view, session: state.session, attempts: state.attempts, cardStates: Object.fromEntries(state.cardStates), plan: state.lastPlan, bankEntries: state.bankEntries.map((entry) => ({ ...entry })), sharedExamples: state.sharedExamples, sharedTotal: state.sharedTotal, sharedStatus: state.sharedStatus, sharedError: state.sharedError, sharedQuery: state.sharedQuery, sharedLoadingMore: state.sharedLoadingMore }),
    getCard: (id) => CARD_BY_ID.get(id),
    getPlan,
  };

  window.PhrasExam.ready = boot();
})();
