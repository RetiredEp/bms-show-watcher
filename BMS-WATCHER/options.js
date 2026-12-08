"use strict";
const $ = (sel, root = document) => root.querySelector(sel);
const pad2 = n => String(n).padStart(2, "0");
const CAT_LABEL = {
  new: "New shows and bookings opening",
  changes: "Changes (availability, edits, removals)",
  baseline: "Full schedule when a tracker first loads",
  health: "Health: summary and errors",
};

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}

let cfg, tstate = {};
const dayText = t => BMS.shortDay(BMS.dateOf(t.url));
const toLocalInput = ms => { const d = new Date(ms); return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate()) + "T" + pad2(d.getHours()) + ":" + pad2(d.getMinutes()); };
let flashTimer;
function flash(text) {
  $("#saved").textContent = text;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { $("#saved").textContent = "Changes save automatically."; }, 6000);
}

// ---- persistence ------------------------------------------------------------------------
async function save() {
  cfg = HUB.normalizeConfig(cfg).config;
  await chrome.storage.local.set({ config: cfg });
  flash("Saved at " + new Date().toLocaleTimeString());
}
async function load() {
  const data = await chrome.storage.local.get(["config", "tstate"]);
  cfg = data.config ? HUB.normalizeConfig(data.config).config : HUB.starterConfig();
  tstate = data.tstate || {};
  if (!data.config) { await save(); flash("Created your Maintenance queue. Copy its invite and subscribe to it in the ntfy app."); }
  renderAll();
}

// ---- helpers ----------------------------------------------------------------------------
async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); flash(done); }
  catch { flash("Could not copy. Select the topic text and copy it by hand."); }
}
function invite(q) {
  const lines = ["Get BookMyShow show alerts on your phone:", "",
    "1. Install the ntfy app (Android or iPhone).",
    "2. Tap + and subscribe to the topic: " + q.topic + " (server ntfy.sh)",
    "   Android shortcut: ntfy://ntfy.sh/" + q.topic,
    "   Any device: https://ntfy.sh/" + q.topic];
  if (q.until) lines.push("", "This feed ends " + HUB.fmtIST(q.until) + ".");
  return lines.join("\n");
}
function confirmButton(label, armedLabel, action) {
  const b = h("button", { type: "button" }, label);
  let timer;
  const reset = () => { b.textContent = label; b.classList.remove("armed"); };
  b.addEventListener("click", () => {
    if (!b.classList.contains("armed")) { b.textContent = armedLabel; b.classList.add("armed"); timer = setTimeout(reset, 4000); return; }
    clearTimeout(timer); reset(); action();
  });
  return b;
}
function setMember(q, trackerId, on) {
  q.trackers = q.trackers.filter(id => id !== trackerId);
  if (on) q.trackers.push(trackerId);
}

// ---- queues -----------------------------------------------------------------------------
function addQueue(kind) {
  const maint = kind === "maint";
  const n = cfg.queues.filter(q => q.name.startsWith(maint ? "Maintenance" : "Friends")).length;
  const name = (maint ? "Maintenance" : "Friends") + (n ? " " + (n + 1) : "");
  cfg.queues.push({ id: HUB.newId("q"), name, topic: HUB.randomTopic(name), get: maint ? ["changes", "baseline", "health"] : ["new"],
    keywords: [], trackers: maint ? cfg.trackers.map(t => t.id) : [], auto: maint, enabled: true, until: null });
  save(); renderQueues(); renderAddQueues();
}
async function sendTest(q, btn) {
  const label = btn.textContent;
  btn.disabled = true; btn.textContent = "Sending…";
  try {
    await save();
    const r = await chrome.runtime.sendMessage({ type: "test", queueId: q.id });
    btn.textContent = r?.ok ? "Sent ✓" : "Not sent";
    if (!r?.ok) flash(r?.error || "ntfy did not accept the message.");
  } catch (err) { btn.textContent = "Not sent"; flash(err.message); }
  setTimeout(() => { btn.textContent = label; btn.disabled = false; }, 2500);
}
function refreshCard(q) {
  const old = $('[data-queue="' + q.id + '"]');
  if (old) old.replaceWith(queueCard(q));
}
function toggleCat(q, cat, input) {
  const next = HUB.CATS.filter(c => (c === cat ? input.checked : q.get.includes(c)));
  if (!next.length) { input.checked = true; flash("A queue has to send at least one thing."); return; }
  q.get = next; save();
}
function setUntil(q, ms) { q.until = Number.isFinite(ms) ? ms : null; save(); refreshCard(q); }

function queueCard(q) {
  const st = HUB.queueStatus(q, Date.now());
  const topicInput = h("input", { type: "text", value: q.topic, "aria-label": "Topic name", style: "min-width:280px" });
  const topicErr = h("span", { class: "err" });
  return h("article", { class: "card queue " + st.state, dataset: { queue: q.id } },
    h("div", { class: "qhead" },
      h("input", { class: "name", value: q.name, maxLength: 30, "aria-label": "Queue name",
        onchange: e => { q.name = e.target.value.trim() || "Queue"; save(); renderAddQueues(); } }),
      h("span", { class: "pill " + st.state }, st.text)),
    h("div", { class: "topic" }, h("code", {}, q.topic),
      h("button", { type: "button", onclick: () => copy(invite(q), "Invite copied. Paste it to your friend.") }, "Copy invite"),
      h("button", { type: "button", onclick: e => sendTest(q, e.target) }, "Send test")),
    h("fieldset", {}, h("legend", {}, "This queue sends"),
      HUB.CATS.map(cat => h("label", { class: "check" },
        h("input", { type: "checkbox", checked: q.get.includes(cat), onchange: e => toggleCat(q, cat, e.target) }), CAT_LABEL[cat]))),
    h("label", { class: "field" }, "Only shows matching (optional, comma separated)",
      h("input", { value: q.keywords.join(", "), placeholder: "e.g. avengers, pcx", onchange: e => { q.keywords = HUB.keywordList(e.target.value); save(); } })),
    h("fieldset", {}, h("legend", {}, "Trackers it covers"),
      cfg.trackers.length
        ? h("div", { class: "chips" }, cfg.trackers.map(t => h("label", { class: "chip" + (HUB.isPast(t, Date.now()) ? " past" : "") },
            h("input", { type: "checkbox", checked: q.trackers.includes(t.id), onchange: e => { setMember(q, t.id, e.target.checked); save(); } }),
            t.name + " · " + dayText(t))))
        : h("p", { class: "hint" }, "Add a tracker below first."),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: q.auto, onchange: e => { q.auto = e.target.checked; save(); } }),
        "Include new trackers automatically")),
    h("fieldset", {}, h("legend", {}, "Access"),
      h("label", { class: "check" }, h("input", { type: "checkbox", checked: q.enabled, onchange: e => { q.enabled = e.target.checked; save(); refreshCard(q); } }),
        "Active (untick to pause without ending it)"),
      h("div", { class: "row", style: "margin-top:6px" },
        h("label", { class: "field inline" }, "Ends at",
          h("input", { type: "datetime-local", value: q.until ? toLocalInput(q.until) : "",
            onchange: e => setUntil(q, e.target.value ? new Date(e.target.value).getTime() : NaN) })),
        h("button", { type: "button", onclick: () => setUntil(q, Math.max(q.until || 0, Date.now()) + HUB.DAY) }, "+1 day"),
        h("button", { type: "button", onclick: () => setUntil(q, Math.max(q.until || 0, Date.now()) + 7 * HUB.DAY) }, "+1 week"),
        h("button", { type: "button", onclick: () => setUntil(q, NaN) }, "No end date"),
        confirmButton("End now", "Click again to end", () => { setUntil(q, Date.now()); flash("Ending. It sends a goodbye message within a minute."); }))),
    h("details", {}, h("summary", {}, "Advanced"),
      h("div", { class: "row" }, topicInput,
        h("button", { type: "button", onclick: () => {
          const v = topicInput.value.trim();
          if (!HUB.TOPIC_RE.test(v)) { topicErr.textContent = "Use 1–64 letters, digits, - or _."; return; }
          q.topic = v; save(); refreshCard(q); flash("Topic changed. Subscribers to the old topic stop receiving alerts.");
        } }, "Use this topic"), topicErr),
      h("div", { class: "row" },
        confirmButton("Rotate topic", "Click again to rotate", () => { q.topic = HUB.randomTopic(q.name); save(); refreshCard(q); flash("New topic. Send people the new invite; the old one goes quiet."); }),
        confirmButton("Delete queue", "Click again to delete", () => { cfg.queues = cfg.queues.filter(x => x.id !== q.id); save(); renderQueues(); renderAddQueues(); }))));
}
function renderQueues() {
  const box = $("#queues");
  box.replaceChildren(...(cfg.queues.length ? cfg.queues.map(queueCard) : [h("p", { class: "empty" }, "No queues yet. Add one below.")]));
}

// ---- trackers ---------------------------------------------------------------------------
function statusOf(t) {
  const now = Date.now();
  if (!t.enabled) return { text: "Paused", cls: "mute" };
  if (HUB.isPast(t, now)) return { text: "Date passed", cls: "mute" };
  const a = tstate[t.id]?.attempt;
  if (!a) return { text: "Not checked yet", cls: "mute" };
  const when = HUB.ago(now - a.at);
  if (a.status === "VERIFIED") return { text: "✓ " + HUB.plural(a.count, "show") + " · " + when, cls: "ok" };
  if (a.status === "NOT_OPEN") return { text: "Waiting for date to open · " + when, cls: "info" };
  return { text: "⚠ " + HUB.STATUS_TEXT[a.status] + " · " + when, cls: "bad" };
}
function refreshStatus() {
  for (const t of cfg.trackers) {
    const cell = $('[data-status="' + t.id + '"]');
    if (!cell) continue;
    const s = statusOf(t);
    cell.textContent = s.text;
    cell.className = "status " + s.cls;
    if (tstate[t.id]?.attempt?.reason) cell.title = tstate[t.id].attempt.reason;
  }
}
function removeTracker(id) {
  cfg.trackers = cfg.trackers.filter(t => t.id !== id);
  for (const q of cfg.queues) q.trackers = q.trackers.filter(x => x !== id);
  save(); renderQueues(); renderTrackers();
}
function trackerRow(t) {
  return h("tr", {},
    h("td", {}, h("input", { type: "checkbox", checked: t.enabled, "aria-label": "Watch " + t.name, onchange: e => { t.enabled = e.target.checked; save(); refreshStatus(); } })),
    h("td", {}, h("input", { class: "cell", value: t.name, maxLength: 30, "aria-label": "Label",
      onchange: e => { t.name = e.target.value.trim() || t.name; save(); renderQueues(); } })),
    h("td", {}, h("a", { href: t.url, target: "_blank", rel: "noreferrer", title: "Open this page on BookMyShow" }, dayText(t))),
    h("td", {}, h("input", { class: "cell", value: t.keywords.join(", "), placeholder: "all shows", "aria-label": "Keywords",
      onchange: e => { t.keywords = HUB.keywordList(e.target.value); save(); } })),
    h("td", {}, h("input", { class: "cell num", type: "number", min: 2, max: 120, value: t.everyMin ?? "", placeholder: String(cfg.intervalMin), "aria-label": "Minutes between checks",
      onchange: e => { t.everyMin = e.target.value === "" ? null : Number(e.target.value); save(); } })),
    h("td", { class: "status", dataset: { status: t.id } }),
    h("td", {}, confirmButton("Remove", "Sure?", () => removeTracker(t.id))));
}
function renderTrackers() {
  const body = $("#trackers");
  body.replaceChildren(...(cfg.trackers.length ? cfg.trackers.map(trackerRow)
    : [h("tr", {}, h("td", { colSpan: 7, class: "empty" }, "No trackers yet. Add one below."))]));
  refreshStatus();
}
function renderAddQueues() {
  const box = $("#add-queues");
  box.replaceChildren(...(cfg.queues.length
    ? cfg.queues.map(q => h("label", { class: "chip" }, h("input", { type: "checkbox", checked: q.auto, dataset: { q: q.id } }), q.name))
    : [h("span", { class: "hint" }, "No queues yet.")]));
}

$("#add-form").addEventListener("submit", async ev => {
  ev.preventDefault();
  const err = $("#f-err");
  err.textContent = "";
  const parsed = HUB.parseTrackerUrl($("#f-url").value);
  if (!parsed.ok) { err.textContent = parsed.error; return; }
  const days = Math.min(7, Math.max(1, Math.round(Number($("#f-days").value) || 1)));
  const name = $("#f-name").value.trim() || HUB.suggestName(parsed.slug);
  const targets = [...document.querySelectorAll("#add-queues input:checked")].map(i => i.dataset.q);
  let added = 0, skipped = 0;
  for (let i = 0; i < days; i++) {
    const url = HUB.addDays(parsed.url, i);
    if (cfg.trackers.some(t => t.url === url)) { skipped++; continue; }
    const t = { id: HUB.newId("t"), name, url, keywords: [], enabled: true, everyMin: null };
    cfg.trackers.push(t);
    for (const q of cfg.queues) if (targets.includes(q.id)) q.trackers.push(t.id);
    added++;
  }
  await save();
  renderQueues(); renderTrackers();
  if (added) { $("#f-url").value = ""; $("#f-name").value = ""; $("#f-days").value = "1"; }
  flash(added ? "Added " + added + " tracker" + (added > 1 ? "s" : "") + (skipped ? " (" + skipped + " already existed)" : "") + ". The first check starts in a few seconds."
    : "Those dates are already being watched.");
});

$("#prune").addEventListener("click", () => {
  const gone = cfg.trackers.filter(t => HUB.isPast(t, Date.now())).map(t => t.id);
  if (!gone.length) { flash("No trackers have passed their date."); return; }
  for (const id of gone) removeTracker(id);
  flash("Removed " + gone.length + " tracker" + (gone.length > 1 ? "s" : "") + ".");
});

// ---- general, import and export --------------------------------------------------------
function renderGeneral() {
  $("#g-interval").value = cfg.intervalMin;
  $("#g-beat").value = cfg.heartbeatHours;
  $("#g-desktop").checked = cfg.desktop;
}
$("#g-interval").addEventListener("change", e => { cfg.intervalMin = Number(e.target.value); save().then(renderGeneral); renderTrackers(); });
$("#g-beat").addEventListener("change", e => { cfg.heartbeatHours = Number(e.target.value); save().then(renderGeneral); });
$("#g-desktop").addEventListener("change", e => { cfg.desktop = e.target.checked; save(); });
$("#add-shared").addEventListener("click", () => addQueue("shared"));
$("#add-maint").addEventListener("click", () => addQueue("maint"));

$("#export").addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(cfg, null, 2)], { type: "application/json" }));
  const a = h("a", { href: url, download: "bms-watcher-settings.json" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  flash("Exported. The file contains your private topic names, so keep it to yourself.");
});
$("#import").addEventListener("change", async e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  try {
    const { config, problems } = HUB.normalizeConfig(JSON.parse(await file.text()));
    cfg = config;
    await save();
    renderAll();
    flash("Imported " + cfg.trackers.length + " trackers and " + cfg.queues.length + " queues." + (problems.length ? " Skipped: " + problems.join(" ") : ""));
  } catch (err) { flash("That file could not be read: " + err.message); }
});

function renderAll() { renderGeneral(); renderQueues(); renderTrackers(); renderAddQueues(); }
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.tstate) { tstate = changes.tstate.newValue || {}; if (cfg) refreshStatus(); }
});
setInterval(() => { if (cfg) refreshStatus(); }, 30000);
load();
