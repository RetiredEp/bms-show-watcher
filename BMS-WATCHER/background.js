importScripts("lib.js", "routing.js", "extract.js");

const NTFY = "https://ntfy.sh/";
const TICK = "bms-tick", SOON = "bms-soon", RETRY = "bms-ntfy-retry";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const store = chrome.storage.local;

// Every storage read-modify-write below runs one at a time through this chain.
let work = Promise.resolve(), running;
function serialize(task) {
  const result = work.then(task);
  work = result.catch(err => console.error("BMS watcher:", err.message));
  return result;
}
function startTick(force) {
  if (!running) running = serialize(() => tick(force)).finally(() => { running = null; });
  return running;
}

// ---- wiring ---------------------------------------------------------------------------
async function ensureAlarms() {
  if (!(await chrome.alarms.get(TICK))) await chrome.alarms.create(TICK, { delayInMinutes: 0.5, periodInMinutes: 1 });
  const { outbox = [], delivery = {} } = await store.get(["outbox", "delivery"]);
  if (outbox.length) await scheduleRetry(delivery);
}
chrome.runtime.onStartup.addListener(() => serialize(ensureAlarms));
chrome.runtime.onInstalled.addListener(() => { serialize(ensureAlarms); chrome.alarms.create(SOON, { when: Date.now() + 3000 }); });
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === TICK || alarm.name === SOON) startTick(false);
  if (alarm.name === RETRY) serialize(flushPhone);
});
// Saving settings starts a pass a few seconds later, so a new tracker is read straight away.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.config) chrome.alarms.create(SOON, { when: Date.now() + 3000 });
});
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg?.type === "checkNow") {
    startTick(true).then(() => reply({ ok: true }), err => reply({ ok: false, error: err.message }));
    return true;
  }
  if (msg?.type === "test") {
    serialize(() => sendTest(msg.queueId)).then(reply, err => reply({ ok: false, error: err.message }));
    return true;
  }
});
serialize(ensureAlarms);

async function loadConfig() {
  const { config } = await store.get("config");
  return HUB.normalizeConfig(config).config;
}

// ---- reading one BookMyShow page -------------------------------------------------------
async function readPage(tabId, url) {
  const deadline = Date.now() + 36000;
  let previous, streak = 0, streakKey = "", last = { status: "INCOMPLETE", reason: "Page did not finish loading." };
  while (Date.now() < deadline) {
    await sleep(2500);
    try {
      const [frame] = await chrome.scripting.executeScript({ target: { tabId }, func: extractShows, args: [url] });
      if (!frame?.result) { previous = undefined; continue; }
      last = frame.result;
      if (last.status === "BLOCKED") return last;
      // A date that is not open yet is redirected to another date. Three identical reads in a row settle it, so a waiting
      // tracker costs about 8 seconds instead of the full 36 and a pass over many trackers stays short.
      if (last.status === "NOT_OPEN" || last.status === "WRONG_PAGE") {
        const key = last.status + "|" + last.url;
        streak = key === streakKey ? streak + 1 : 1;
        streakKey = key;
        previous = undefined;
        if (streak >= 3) return last;
        continue;
      }
      streak = 0; streakKey = "";
      if (last.status === "VERIFIED") {
        const signature = BMS.signature(last);
        if (signature === previous) return last;
        previous = signature;
      } else previous = undefined;
    } catch (err) {
      if (/no tab with id|invalid tab id/i.test(err.message)) return { status: "CANCELLED", reason: "Watch tab closed before the check finished." };
      previous = undefined;
      last = { status: "INCOMPLETE", reason: "Page could not be read: " + err.message };
    }
  }
  return last.status === "VERIFIED" ? { status: "INCOMPLETE", reason: "The show list did not settle.", url: last.url } : last;
}

async function checkTracker(t, cfg) {
  let tabId, page;
  try {
    const tab = await chrome.tabs.create({ url: t.url, active: false });
    tabId = tab.id;
    page = await readPage(tabId, t.url);
  } catch (err) { page = { status: "ERROR", reason: err.message }; }
  finally {
    if (tabId != null) {
      try { await chrome.tabs.remove(tabId); } catch { /* The user may have closed the tab. */ }
    }
  }
  await record(t, page, cfg);
}

// ---- one pass over everything that is due ------------------------------------------------
async function tick(force) {
  const cfg = await loadConfig();
  let now = Date.now();
  const data = await store.get(["tstate", "qstate", "beat"]);
  const tstate = data.tstate || {};
  for (const id of Object.keys(tstate)) if (!cfg.trackers.some(t => t.id === id)) delete tstate[id]; // tracker was deleted
  const kept = HUB.housekeeping(cfg, data.qstate || {}, now);
  await store.set({ tstate, qstate: kept.qstate });
  await enqueue(kept.entries, cfg);

  for (const t of HUB.dueTrackers(cfg, tstate, now, force)) await checkTracker(t, cfg);

  now = Date.now();
  const fresh = (await store.get("tstate")).tstate || {};
  const live = cfg.trackers.some(t => t.enabled && !HUB.isPast(t, now));
  const beatDue = cfg.heartbeatHours > 0 && (!data.beat || now - data.beat >= cfg.heartbeatHours * HUB.HOUR);
  if (live && (force || beatDue)) {
    await enqueue(HUB.digestEntries(cfg, fresh, now, force), cfg);
    await store.set({ beat: now });
  }
  const failing = cfg.trackers.some(t => !["VERIFIED", "NOT_OPEN", "CANCELLED", undefined].includes(fresh[t.id]?.attempt?.status));
  await chrome.action.setBadgeText({ text: failing ? "!" : "" });
  await flushPhone();
}

async function record(t, page, cfg) {
  const { tstate = {} } = await store.get("tstate");
  const now = Date.now(), minutes = HUB.every(t, cfg);
  let st = tstate[t.id];
  if (!st || st.schema !== 3 || st.url !== t.url) st = { schema: 3, url: t.url, shows: [], bad: 0, lastGood: 0, sawClosed: false, alerted: false, nextDue: 0 };
  const entries = [];

  if (page.status === "CANCELLED") {
    st.nextDue = now + 60000; // tab was closed mid-check: try again in a minute, keep the last real result
  } else {
    st.attempt = { at: now, status: page.status, reason: page.reason || "", count: page.shows?.length || 0 };
    st.nextDue = now + minutes * 60000;
    if (page.status === "VERIFIED") {
      // The first read of a date that was already open is just a baseline. If the date was closed or empty before, whatever
      // appears now is news, so it is reported as "added".
      const initial = !st.lastGood && !st.sawClosed;
      const result = BMS.reconcile(st.shows, page.shows, { TARGET_URL: t.url, WATCH_KEYWORDS: t.keywords, ALERT_ON_STATUS_CHANGE: true }, now, initial);
      st.shows = result.shows;
      st.lastGood = now;
      st.bad = 0;
      if (!page.shows.length) st.sawClosed = true;
      entries.push(...HUB.planChanges(result.changes, t, cfg, now));
      if (st.alerted) { st.alerted = false; entries.push(...HUB.healthEntries(cfg, now, t.id, HUB.recoveredMessage(t, st))); }
    } else if (page.status === "NOT_OPEN") {
      st.bad = 0;
      st.sawClosed = true; // waiting for the date to open is normal, not an error
    } else {
      st.bad++;
      const first = page.status === "BLOCKED" || page.status === "WRONG_PAGE" ? 1 : 3;
      if (st.bad === first || (st.bad > first && (st.bad - first) % 12 === 0)) {
        st.alerted = true;
        entries.push(...HUB.healthEntries(cfg, now, t.id, HUB.errorMessage(t, st, page), true));
      }
      if (page.status === "BLOCKED") st.nextDue = now + Math.max(minutes, 15) * 60000; // do not hammer a challenge page
    }
    st.debug = { url: page.url || "", source: page.source || "", first: page.shows?.slice(0, 8) || [], awaitingRemoval: st.shows.filter(s => s.missing).length };
  }
  tstate[t.id] = st;
  await store.set({ tstate });
  await enqueue(entries, cfg);
}

// ---- delivery: durable outbox with retry -------------------------------------------------
async function enqueue(entries, cfg) {
  if (!entries.length) return [];
  const { outbox = [] } = await store.get("outbox");
  const added = entries.map(e => ({ id: crypto.randomUUID(), topic: e.topic, queueId: e.queueId, message: e.message }));
  await store.set({ outbox: outbox.concat(added) });
  if (cfg.desktop) {
    const shown = new Set();
    for (const e of entries) {
      if (!e.notify) continue;
      const key = e.message.title + "\n" + e.message.message;
      if (shown.has(key)) continue;
      shown.add(key);
      try { await chrome.notifications.create({ type: "basic", iconUrl: "icon.png", title: e.message.title, message: e.message.message.slice(0, 300) }); }
      catch (err) { console.warn("Desktop notification:", err.message); }
    }
  }
  return added.map(e => e.id);
}

async function sendTest(queueId) {
  const cfg = await loadConfig();
  const q = cfg.queues.find(x => x.id === queueId);
  if (!q) return { ok: false, error: "Queue not found. Wait a moment after saving, then try again." };
  const [id] = await enqueue([{ queueId: q.id, topic: q.topic, cat: "test", message: HUB.testMessage(q, cfg, Date.now()) }], { desktop: false });
  await flushPhone();
  const { outbox = [], delivery = {} } = await store.get(["outbox", "delivery"]);
  return outbox.some(e => e.id === id) ? { ok: false, error: delivery.lastError || "ntfy did not accept it yet; it will retry." } : { ok: true };
}

async function scheduleRetry(delivery) {
  const when = Math.max(Date.now() + 30000, delivery.nextTry || 0);
  const alarm = await chrome.alarms.get(RETRY);
  if (!alarm || alarm.scheduledTime > when + 1000 || alarm.scheduledTime < (delivery.nextTry || 0) - 1000) {
    await chrome.alarms.create(RETRY, { when });
  }
}
function retryAfter(value, now) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  return Math.max(0, Date.parse(value) - now) || 0;
}
async function flushPhone() {
  let { outbox = [], delivery = {} } = await store.get(["outbox", "delivery"]);
  if (!outbox.length) { await chrome.alarms.clear(RETRY); return; }
  await scheduleRetry(delivery);
  if (Date.now() < (delivery.nextTry || 0)) return;
  for (let sent = 0; outbox.length && sent < 20; sent++) {
    const entry = outbox[0];
    let delay = 0;
    try {
      const response = await fetch(NTFY, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: entry.topic, ...entry.message }), signal: AbortSignal.timeout(10000) });
      if (!response.ok) {
        delay = retryAfter(response.headers.get("Retry-After"), Date.now());
        throw new Error("ntfy returned HTTP " + response.status);
      }
    } catch (err) {
      const attempts = (delivery.attempts || 0) + 1;
      const backoff = Math.min(3600000, 60000 * 2 ** Math.min(attempts - 1, 6));
      delivery = { ...delivery, attempts, lastError: err.message, nextTry: Date.now() + Math.max(backoff, delay) };
      await store.set({ delivery });
      await scheduleRetry(delivery);
      return;
    }
    outbox = outbox.slice(1);
    delivery = { attempts: 0, lastError: "", lastAccepted: Date.now(), nextTry: 0 };
    await store.set({ outbox, delivery });
  }
  if (outbox.length) await scheduleRetry(delivery);
  else await chrome.alarms.clear(RETRY);
}
