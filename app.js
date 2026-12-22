import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import { getAuth, signInAnonymously, connectAuthEmulator } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import {
  getDatabase, ref, onValue, get, set, update, remove, serverTimestamp, connectDatabaseEmulator,
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-database.js";
import { activeConfig, isConfigured, USE_EMULATORS } from "./firebase-config.js";
import { drawAssignments, randomCode } from "./draw.js";

const ROOM_TTL_MS = 604800000; // 7 days. Keep in sync with database.rules.json.
const MAX_PEOPLE = 100;
const STORE_KEY = "secretSanta.rooms.v2";
const VIEWS = ["setup", "home", "create", "join", "room"];
const NOT_FOUND = "Room not found. Check the code and try again.";
const EXPIRED = "This room has expired.";
const GONE_MSG = "You are no longer in this room. The host may have removed you, or it was opened on another device.";
const OFFLINE_MSG = "Could not reach the server. Check your connection and try again.";

const $ = (id) => document.getElementById(id);
let auth, db, authReady;
let timeOffset = 0;
let cur = null; // open room: { entry, unsubs, data:{name,status,people,claims}, codes, leaving }

class UserError extends Error {}
const isDenied = (e) => e?.code === "PERMISSION_DENIED" || /permission[_ ]denied/i.test(e?.message || "");
const now = () => Date.now() + timeOffset;

// ---------- small UI helpers ----------
function show(view) {
  if (view !== "room") closeRoom();
  VIEWS.forEach((v) => ($(`view-${v}`).hidden = v !== view));
  clearError();
  window.scrollTo(0, 0);
}
function showError(msg) {
  const box = $("error");
  box.textContent = msg;
  box.hidden = false;
  box.scrollIntoView({ block: "center" }); // the user may have scrolled down on a phone
}
function clearError() {
  $("error").hidden = true;
  $("error").textContent = "";
}
let toastTimer;
function toast(msg) {
  const box = $("toast");
  box.textContent = msg;
  box.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove("show"), 1800);
}
function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(label, className, onClick) {
  const b = el("button", `btn ${className}`, label);
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}
function friendly(e) {
  if (e instanceof UserError) return e.message;
  if (isDenied(e)) return "That was not allowed. The room may have changed or expired. Reload and try again.";
  return OFFLINE_MSG;
}
// Disables the button while fn runs and shows any error in the aria-live box.
async function busy(btn, fn) {
  if (btn.disabled) return;
  btn.disabled = true;
  clearError();
  try {
    await fn();
  } catch (e) {
    console.error(e);
    showError(friendly(e));
  } finally {
    btn.disabled = false;
  }
}
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = el("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    if (!ok) return toast("Could not copy. Please copy it by hand.");
  }
  toast("Copied!");
}
// Native share sheet (WhatsApp etc.) when available, otherwise a WhatsApp link.
async function shareText(text) {
  if (navigator.share) {
    try {
      await navigator.share({ text });
    } catch (e) {
      if (e?.name !== "AbortError") copyText(text);
    }
    return;
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener");
}
const normCode = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const nameKey = (s) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const baseUrl = () => `${location.origin}${location.pathname}`;
const personalLink = (room, code) => `${baseUrl()}#room=${room}&code=${code}`;

function cleanText(value, label, max) {
  const s = String(value || "").replace(/\s+/g, " ").trim();
  if (!s) throw new UserError(`${label} is required.`);
  if ([...s].length > max) throw new UserError(`${label} must be at most ${max} characters.`);
  if (/[\u0000-\u001f\u007f]/.test(s)) throw new UserError(`${label} contains invalid characters.`);
  return s;
}

// ---------- rooms saved on this device ----------
function loadStore() {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY)) || {};
  } catch {
    return {};
  }
}
function writeStore(all) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(all)); } catch { /* storage unavailable */ }
}
function saveEntry(entry) {
  const all = loadStore();
  all[entry.room] = entry;
  writeStore(all);
}
function dropEntry(room) {
  const all = loadStore();
  delete all[room];
  writeStore(all);
}

// ---------- database helpers ----------
const R = (room, path = "") => ref(db, `rooms/${room}${path ? `/${path}` : ""}`);
const val = async (room, path) => (await get(R(room, path))).val();

// 'missing' | 'expired' | 'ok' (createdAt is the only field any signed-in user may read).
async function roomState(room) {
  const created = await val(room, "createdAt");
  if (typeof created !== "number") return "missing";
  return created + ROOM_TTL_MS <= now() ? "expired" : "ok";
}
async function purgeExpired(room) {
  try {
    await remove(R(room));
    dropEntry(room);
  } catch (e) {
    console.error(e); // keep the saved entry: the server did not confirm the expiry
  }
}
async function requireRoom(room) {
  const state = await roomState(room);
  if (state === "missing") throw new UserError(NOT_FOUND);
  if (state === "expired") {
    await purgeExpired(room);
    throw new UserError(EXPIRED);
  }
}

// ---------- navigation ----------
function closeRoom() {
  if (cur) cur.unsubs.forEach((u) => u());
  cur = null;
  $("draw-bar").hidden = true;
  document.body.classList.remove("has-bar");
}
function goHome() {
  history.replaceState(null, "", location.pathname + location.search);
  renderSaved();
  show("home");
}
function renderSaved() {
  const entries = Object.values(loadStore());
  $("saved-card").hidden = entries.length === 0;
  const list = $("saved-rooms");
  list.replaceChildren();
  for (const entry of entries) {
    const li = el("li");
    li.append(el("div", "name", `${entry.name} - ${entry.personName}${entry.isHost ? " (host)" : ""}`));
    const actions = el("div", "saved-actions");
    actions.append(
      button("Open", "green small", () => openFromHome(entry)),
      button("Forget", "ghost small", () => {
        if (!confirm("Remove this room from this device? Make sure you saved your recovery code.")) return;
        dropEntry(entry.room);
        renderSaved();
      }),
    );
    li.append(actions);
    list.append(li);
  }
}
async function openFromHome(entry) {
  clearError();
  try {
    await openRoom(entry);
  } catch (e) {
    console.error(e);
    showError(friendly(e));
  }
}

// Room is confirmed gone/removed: work out why, drop the saved entry, tell the user.
async function gone(state) {
  if (cur !== state || state.leaving) return;
  state.leaving = true;
  const room = state.entry.room;
  goHome();
  let message = GONE_MSG;
  try {
    const status = await roomState(room);
    if (status === "missing") message = "This room no longer exists. It was deleted or has expired.";
    if (status === "expired") {
      await purgeExpired(room);
      message = EXPIRED;
    }
  } catch {
    showError(OFFLINE_MSG); // could not confirm: keep the saved entry (it holds the recovery code)
    return;
  }
  dropEntry(room);
  renderSaved();
  showError(message);
}

// ---------- create ----------
$("form-create").addEventListener("submit", (ev) => {
  ev.preventDefault();
  busy($("create-submit"), async () => {
    const hostName = cleanText($("c-host").value, "Your name", 40);
    const roomName = cleanText($("c-room").value, "Room name", 60);
    const names = $("c-names").value.split("\n").map((s) => s.trim()).filter(Boolean).map((s) => cleanText(s, "Each name", 40));
    if (names.length + 1 > MAX_PEOPLE) throw new UserError(`At most ${MAX_PEOPLE} people per room.`);
    const seen = new Set();
    for (const n of [hostName, ...names]) {
      if (seen.has(nameKey(n))) throw new UserError(`The name "${n}" is used twice. Every person needs a different name (you are added automatically).`);
      seen.add(nameKey(n));
    }

    const uid = auth.currentUser.uid;
    const recoveryCode = randomCode(16);
    const people = { host: { name: hostName } };
    const codes = {};
    for (const n of names) {
      const pid = `P${randomCode(10)}`;
      let code;
      do code = randomCode(8); while (codes[code]);
      people[pid] = { name: n };
      codes[code] = pid;
    }

    for (let attempt = 0; attempt < 5; attempt++) {
      const room = randomCode(6);
      if ((await val(room, "createdAt")) !== null) continue; // code taken
      const entry = { room, name: roomName, isHost: true, pid: "host", personName: hostName, recoveryCode, fresh: true };
      saveEntry(entry); // saved first so the recovery code is never lost
      try {
        await set(R(room), {
          name: roomName, createdAt: serverTimestamp(), status: "waiting", people, codes,
          claims: { host: uid }, members: { [uid]: { pid: "host", proof: recoveryCode } }, recovery: { [recoveryCode]: "host" },
        });
      } catch (e) {
        dropEntry(room);
        if (isDenied(e)) continue; // lost a race for this room code: try another
        throw e;
      }
      return openRoom(entry);
    }
    throw new UserError("Could not create a room code. Please try again.");
  });
});

// ---------- join / recover ----------
async function holdsSeat(room, pid) {
  try {
    return (await val(room, `claims/${pid}`)) === auth.currentUser.uid;
  } catch (e) {
    if (isDenied(e)) return false; // not an active member
    throw e;
  }
}

async function entryFor(room, pid, extra) {
  const [name, personName] = await Promise.all([val(room, "name"), val(room, `people/${pid}/name`)]);
  return { room, name, isHost: pid === "host", pid, personName, ...extra };
}

async function joinWith(room, code) {
  const saved = loadStore()[room];
  if (saved) {
    // Never overwrite a person saved on this device with a different person.
    if (saved.code && saved.code === code) return openRoom(saved);
    throw new UserError(`This browser already has "${saved.personName}" in this room. Open it from the home page, or use another browser for a different person.`);
  }
  await requireRoom(room);
  const uid = auth.currentUser.uid;
  const pid = await val(room, `codes/${code}`);
  if (!pid) throw new UserError("That personal code is not valid for this room.");
  const recoveryCode = randomCode(16);
  try {
    await update(ref(db), {
      [`rooms/${room}/members/${uid}`]: { pid, proof: code },
      [`rooms/${room}/claims/${pid}`]: uid,
      [`rooms/${room}/recovery/${recoveryCode}`]: pid,
    });
  } catch (e) {
    if (!isDenied(e)) throw e;
    const mine = await val(room, `members/${uid}`);
    if (mine?.pid === pid && (await holdsSeat(room, pid))) {
      // This browser already holds that seat (local data was cleared): just mint a new recovery code.
      await set(R(room, `recovery/${recoveryCode}`), pid);
    } else if (mine && (await holdsSeat(room, mine.pid))) {
      throw new UserError("This browser already joined this room as another person. Use another browser or device for a different person.");
    } else {
      throw new UserError("This personal code was already used. If it is yours, use your recovery code (see \"Lost access?\"). Otherwise ask the host.");
    }
  }
  const entry = await entryFor(room, pid, { code, recoveryCode, fresh: true });
  saveEntry(entry);
  return openRoom(entry);
}

// Takes over a seat with its recovery code (the code stays valid; host rights follow claims/host).
async function recoverWith(room, recoveryCode, extra = {}) {
  await requireRoom(room);
  const uid = auth.currentUser.uid;
  const pid = await val(room, `recovery/${recoveryCode}`);
  if (!pid) throw new UserError("That recovery code is not valid for this room.");
  try {
    await update(ref(db), {
      [`rooms/${room}/members/${uid}`]: { pid, proof: recoveryCode },
      [`rooms/${room}/claims/${pid}`]: uid,
    });
  } catch (e) {
    if (!isDenied(e)) throw e;
    throw new UserError("This recovery code could not be used. This browser may already be a different person in this room, or that person was removed.");
  }
  const entry = await entryFor(room, pid, { recoveryCode, ...extra });
  saveEntry(entry);
  return entry;
}

$("form-join").addEventListener("submit", (ev) => {
  ev.preventDefault();
  busy($("join-submit"), () => joinWith(normCode($("j-room").value), normCode($("j-code").value)));
});

$("form-recover").addEventListener("submit", (ev) => {
  ev.preventDefault();
  busy($("recover-submit"), async () => {
    const entry = await recoverWith(normCode($("r-room").value), normCode($("r-code").value), { fresh: true });
    await openRoom(entry);
  });
});

// ---------- the room screen ----------
// Verifies the seat before showing anything. Throws on network errors (the caller keeps the saved
// entry); drops the entry only when the server confirms the room or seat is gone.
async function openRoom(entry) {
  closeRoom();
  const { room } = entry;
  const status = await roomState(room); // network errors propagate; the saved entry is kept
  if (status !== "ok") {
    if (status === "expired") await purgeExpired(room);
    else dropEntry(room);
    renderSaved();
    throw new UserError(status === "expired" ? EXPIRED : "This room no longer exists. It was deleted or has expired.");
  }

  if (!(await holdsSeat(room, entry.pid))) {
    const mine = await val(room, `members/${auth.currentUser.uid}`);
    if (!mine && entry.recoveryCode) {
      // New browser session but saved on this device: use the saved recovery code once.
      try {
        entry = await recoverWith(room, entry.recoveryCode, { fresh: false });
      } catch (e) {
        if (e instanceof UserError) {
          dropEntry(room);
          renderSaved();
          throw new UserError(GONE_MSG);
        }
        throw e;
      }
    } else {
      dropEntry(room);
      renderSaved();
      throw new UserError(GONE_MSG);
    }
  }

  const state = { entry, unsubs: [], data: { name: entry.name, status: "waiting", people: {}, claims: {} }, codes: {}, leaving: false };
  cur = state;
  history.replaceState(null, "", `${location.pathname}${location.search}#room=${room}`);
  show("room");
  $("view-room").classList.toggle("host", entry.isHost);
  $("host-panel").hidden = !entry.isHost;
  $("host-counts").hidden = !entry.isHost;
  $("result").hidden = true;
  $("gift-box").hidden = true;
  $("btn-reveal").hidden = false;
  $("result-name").textContent = "";
  $("me-name").textContent = entry.personName;
  $("room-title").textContent = entry.name;
  $("room-code").textContent = room;
  $("recovery-code").textContent = entry.recoveryCode || "-";
  $("recovery-help").textContent = entry.isHost
    ? "This is also your host key. Keep it private: anyone with it can take over as host. Save it to open this room on another phone or browser."
    : "Save this to open your result on another phone or browser.";
  $("recovery").open = !!entry.fresh;
  if (entry.fresh) saveEntry({ ...entry, fresh: false });

  const listen = (path, apply) => {
    state.unsubs.push(onValue(R(room, path), (snap) => {
      if (cur !== state) return;
      apply(snap.val());
      renderRoom();
    }, (err) => {
      console.error(err);
      if (isDenied(err)) gone(state);
    }));
  };
  listen("name", (v) => { if (v) state.data.name = v; });
  listen("status", (v) => { state.data.status = v || "waiting"; });
  listen("people", (v) => { state.data.people = v || {}; });
  listen("claims", (v) => {
    state.data.claims = v || {};
    if (state.data.claims[entry.pid] !== auth.currentUser.uid) gone(state);
  });
  if (entry.isHost) listen("codes", (v) => { state.codes = v || {}; });
  renderRoom();
}

function renderRoom() {
  if (!cur) return;
  const { entry, data, codes } = cur;
  const done = data.status === "completed";
  const codeOf = Object.fromEntries(Object.entries(codes).map(([code, pid]) => [pid, code]));
  const people = Object.entries(data.people)
    .map(([pid, p]) => ({ pid, name: p.name, isHost: pid === "host", joined: !!data.claims[pid] }))
    .sort((a, b) => Number(b.isHost) - Number(a.isHost) || a.name.localeCompare(b.name));
  const joined = people.filter((p) => p.joined).length;

  $("room-title").textContent = data.name;
  const badge = $("status-badge");
  badge.textContent = done ? "Draw Completed" : "Waiting";
  badge.className = `badge ${done ? "done" : "pending"}`;
  $("wait-card").hidden = done;
  $("result-card").hidden = !done;
  $("result-hint").textContent = entry.isHost ? "The draw is done. You only ever see your own result." : "The draw is done.";
  $("count").textContent = String(people.length);

  const list = $("people");
  list.replaceChildren();
  for (const p of people) {
    const li = el("li");
    const top = el("div", "p-top");
    top.append(el("span", "name", p.isHost ? `${p.name} (host)` : p.name), el("span", `badge ${p.joined ? "done" : "pending"}`, p.joined ? "Joined" : "Not joined"));
    li.append(top);
    if (entry.isHost && !p.isHost) li.append(...hostRow(p, codeOf[p.pid]));
    list.append(li);
  }

  if (entry.isHost) {
    $("host-counts").textContent = `${people.length} people in total, ${joined} joined.${done ? " Re-shuffle makes a brand-new draw for the current list. Add or remove people first, then re-shuffle." : ""}`;
    $("btn-draw").disabled = people.length < 2;
    $("btn-draw").textContent = done ? "Re-shuffle" : "Start Random Draw";
    $("draw-info").textContent = `${joined} of ${people.length} joined`;
    $("draw-bar").hidden = false;
    document.body.classList.add("has-bar");
  }
}

function hostRow(person, code) {
  const out = [];
  const room = cur.entry.room;
  const usable = code && !person.joined; // a personal code works once
  if (usable) out.push(codeLine(code));
  const actions = el("div", "p-actions");
  if (usable) {
    const link = personalLink(room, code);
    actions.append(
      button("Share", "green small", () => shareText(`Hi ${person.name}! You're in our Secret Santa "${cur.data.name}".\nOpen your personal link: ${link}\n(Room ${room}, your code ${code})`)),
      button("Copy Link", "ghost small", () => copyText(link)),
    );
  }
  const remove = button("Remove", "danger small", () => {
    if (!confirm(`Remove ${person.name} from the room?`)) return;
    busy(remove, () => removePerson(person.pid, code));
  });
  actions.append(remove);
  out.push(actions);
  return out;
}
function codeLine(code) {
  const p = el("p", "p-code");
  p.append(el("span", "code", code));
  return p;
}

// ---------- host actions ----------
function removePerson(pid, code) {
  const room = cur.entry.room;
  const updates = {
    [`rooms/${room}/people/${pid}`]: null,
    [`rooms/${room}/claims/${pid}`]: null,
    [`rooms/${room}/assignments/${pid}`]: null,
  };
  if (code) updates[`rooms/${room}/codes/${code}`] = null;
  return update(ref(db), updates);
}

$("form-add").addEventListener("submit", (ev) => {
  ev.preventDefault();
  busy($("add-submit"), async () => {
    const state = cur;
    const room = state.entry.room;
    const name = cleanText($("a-name").value, "Name", 40);
    const people = Object.values(state.data.people);
    if (people.length >= MAX_PEOPLE) throw new UserError(`At most ${MAX_PEOPLE} people per room.`);
    if (people.some((p) => nameKey(p.name) === nameKey(name))) throw new UserError(`"${name}" is already in the room.`);
    const pid = `P${randomCode(10)}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = randomCode(8);
      if (state.codes[code]) continue;
      try {
        await update(ref(db), { [`rooms/${room}/people/${pid}`]: { name }, [`rooms/${room}/codes/${code}`]: pid });
        $("a-name").value = "";
        toast("Person added");
        return;
      } catch (e) {
        if (!isDenied(e)) throw e;
      }
    }
    throw new UserError("Could not add this person. The room changed. Please try again.");
  });
});

$("copy-invite").addEventListener("click", () => copyText(`${baseUrl()}#room=${cur.entry.room}`));
$("share-invite").addEventListener("click", () => {
  const room = cur.entry.room;
  shareText(`Join our Secret Santa "${cur.data.name}": ${baseUrl()}#room=${room}\nRoom code: ${room}\nYou will also need your personal code from the host.`);
});

$("btn-draw").addEventListener("click", () => {
  const state = cur;
  const missing = Object.entries(state.data.people).filter(([pid]) => !state.data.claims[pid]).map(([, p]) => p.name);
  const again = state.data.status === "completed";
  let message = "Start the draw? You can re-shuffle later if needed.";
  if (missing.length) message += `\n\nNot joined yet: ${missing.join(", ")}.\nThey will still get their result when they join.`;
  if (again) message = "Re-shuffle? Everyone gets a NEW person. Anyone who already revealed will see a different name.";
  if (!confirm(message)) return;
  busy($("btn-draw"), async () => {
    const room = state.entry.room;
    const people = await val(room, "people"); // fresh list, not the cached one
    const pids = Object.keys(people || {});
    if (pids.length < 2) throw new UserError("Add at least 2 people before drawing.");
    let map = drawAssignments(pids);
    const updates = { [`rooms/${room}/status`]: "completed" };
    for (const [giver, receiver] of Object.entries(map)) updates[`rooms/${room}/assignments/${giver}`] = receiver;
    map = null; // never kept, logged or shown
    try {
      await update(ref(db), updates);
    } catch (e) {
      if (!isDenied(e)) throw e;
      throw new UserError("The draw could not be saved. The list may have changed. Reload and try again.");
    }
    toast(again ? "Re-shuffled!" : "Draw completed!");
  }).then(renderRoom); // busy() re-enables the button; re-render puts the right state back
});

$("btn-delete").addEventListener("click", () => {
  if (!confirm("Delete this room for everyone? This cannot be undone.")) return;
  busy($("btn-delete"), async () => {
    const state = cur;
    const { room } = state.entry;
    state.unsubs.forEach((u) => u()); // stop listening so no "removed" message appears
    state.unsubs = [];
    try {
      await remove(R(room));
    } catch (e) {
      if (cur === state) openRoom(state.entry).catch(console.error);
      throw e;
    }
    dropEntry(room);
    goHome();
    toast("Room deleted");
  });
});

$("copy-recovery").addEventListener("click", () => copyText(cur?.entry.recoveryCode || ""));

// ---------- reveal ----------
$("btn-reveal").addEventListener("click", () => {
  busy($("btn-reveal"), async () => {
    const state = cur;
    if (!state) return;
    const snap = await get(R(state.entry.room, `assignments/${state.entry.pid}`));
    if (cur !== state) return;
    const targetName = snap.exists() ? state.data.people[snap.val()]?.name : null;
    if (!targetName) throw new UserError("Your result is not ready yet. Please try again in a moment.");
    $("btn-reveal").hidden = true;
    const box = $("gift-box");
    box.hidden = false;
    box.textContent = "🎁";
    box.classList.add("shake");
    if (!reducedMotion()) await sleep(1300);
    box.classList.remove("shake");
    if (cur !== state) return; // user switched rooms during the animation
    box.textContent = "🎉";
    $("result-name").textContent = targetName;
    $("result").hidden = false;
  });
});

$("btn-hide").addEventListener("click", () => {
  $("result").hidden = true;
  $("result-name").textContent = "";
  $("gift-box").hidden = true;
  $("btn-reveal").hidden = false;
});

// ---------- start ----------
document.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", goHome));
$("brand").addEventListener("click", goHome);
$("go-create").addEventListener("click", () => show("create"));
$("go-join").addEventListener("click", () => show("join"));

async function route() {
  const params = new URLSearchParams(location.hash.slice(1));
  const room = normCode(params.get("room"));
  const code = normCode(params.get("code"));
  if (!room) return cur ? undefined : goHome();
  if (!code) {
    if (cur?.entry.room === room) return;
    const saved = loadStore()[room];
    if (saved) return openFromHome(saved);
    $("j-room").value = room;
    return show("join");
  }
  $("j-room").value = room;
  $("j-code").value = code;
  show("join");
  await busy($("join-submit"), () => joinWith(room, code));
}

// Saved rooms that are deleted or expired are cleaned up when the app opens.
async function sweepSaved() {
  await Promise.all(Object.keys(loadStore()).map(async (room) => {
    try {
      const status = await roomState(room);
      if (status === "expired") await purgeExpired(room);
      else if (status === "missing") dropEntry(room);
    } catch { /* offline: keep everything */ }
  }));
  if (!cur && !$("view-home").hidden) renderSaved();
}

async function init() {
  if (!isConfigured) return show("setup");
  const app = initializeApp(activeConfig);
  auth = getAuth(app);
  db = getDatabase(app);
  if (USE_EMULATORS) {
    connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    connectDatabaseEmulator(db, "127.0.0.1", 9000);
  }
  authReady = (async () => {
    await auth.authStateReady();
    if (!auth.currentUser) await signInAnonymously(auth);
  })();
  try {
    await authReady;
  } catch (e) {
    console.error(e);
    show("setup");
    $("setup-text").textContent = "Could not sign in. In the Firebase console, enable Authentication > Sign-in method > Anonymous, and add this website's domain under Authentication > Settings > Authorized domains.";
    return;
  }
  onValue(ref(db, ".info/serverTimeOffset"), (s) => { timeOffset = s.val() || 0; });
  await route();
  window.addEventListener("hashchange", route);
  sweepSaved();
}

init();
