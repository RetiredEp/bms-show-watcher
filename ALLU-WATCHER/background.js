importScripts("config.js", "lib.js", "extract.js");

const POLL = "bms-watch", RETRY = "bms-ntfy-retry";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const store = chrome.storage.local;
let work = Promise.resolve(), checking;
function serialize(task) {
  const result = work.then(task);
  work = result.catch(err => console.error("BMS watcher:", err.message));
  return result;
}

async function ensureAlarms() {
  const alarm = await chrome.alarms.get(POLL);
  const interval = Math.max(5, CONFIG.INTERVAL_MIN);
  if (alarm?.periodInMinutes !== interval) await chrome.alarms.create(POLL, {delayInMinutes:0.5, periodInMinutes:interval});
  const {outbox = [], delivery = {}} = await store.get(["outbox", "delivery"]);
  if (outbox.length) await scheduleRetry(delivery);
}
function startCheck(manual) {
  if (!checking) checking = serialize(() => check(manual)).finally(() => { checking = null; });
  return checking;
}
chrome.runtime.onStartup.addListener(() => serialize(ensureAlarms));
chrome.runtime.onInstalled.addListener(() => serialize(ensureAlarms));
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === POLL) startCheck(false);
  if (alarm.name === RETRY) serialize(flushPhone);
});
chrome.action.onClicked.addListener(() => startCheck(true));
serialize(ensureAlarms);

async function readPage(tabId) {
  const deadline = Date.now() + 36000;
  let previous, last = {status:"INCOMPLETE", reason:"Page did not finish loading."};
  while (Date.now() < deadline) {
    await sleep(2500);
    try {
      const [frame] = await chrome.scripting.executeScript({target:{tabId}, func:extractShows, args:[CONFIG.TARGET_URL]});
      if (!frame?.result) { previous = undefined; continue; }
      last = frame.result;
      if (last.status === "BLOCKED") return last;
      if (last.status === "VERIFIED") {
        const signature = BMS.signature(last);
        if (signature === previous) return last;
        previous = signature;
      } else previous = undefined;
    } catch (err) {
      if (/no tab with id|invalid tab id/i.test(err.message)) {
        return {status:"CANCELLED", reason:"Watch tab closed before the check finished."};
      }
      previous = undefined;
      last = {status:"INCOMPLETE", reason:"Page could not be read: " + err.message};
    }
  }
  return last.status === "VERIFIED" ? {status:"INCOMPLETE", reason:"The show list did not settle.", url:last.url} : last;
}

const healthNames = {VERIFIED:"Verified", BLOCKED:"Check blocked", NOT_OPEN:"Target date not displayed",
  WRONG_PAGE:"Wrong cinema page", INCOMPLETE:"Listing incomplete", ERROR:"Check failed"};
function healthMessage(st, title, priority) {
  const when = st.lastGood ? new Date(st.lastGood).toLocaleString("en-IN", {timeZone:"Asia/Kolkata",
    day:"numeric", month:"short", hour:"2-digit", minute:"2-digit"}) + " IST" : "No successful check yet";
  const lines = [BMS.shortDay(BMS.dateOf(CONFIG.TARGET_URL)) + " · " + healthNames[st.attempt.status]];
  if (st.attempt.status === "VERIFIED") lines.push(st.attempt.count + " screenings parsed");
  else lines.push(st.attempt.reason);
  lines.push("Last verified · " + when);
  return {title:CONFIG.CINEMA + " · " + title, message:lines.join("\n"), priority, click:CONFIG.TARGET_URL};
}
async function record(page, manual) {
  const data = await store.get(["st", "outbox", "delivery"]);
  const now = Date.now();
  if (page.status === "CANCELLED") {
    const st = data.st;
    const debug = {at:new Date(now).toISOString(), status:page.status, reason:page.reason,
      lastVerified:st?.lastGood ? new Date(st.lastGood).toISOString() : null};
    if (st?.schema === 2) await store.set({st:{...st, attempt:{at:now, status:page.status, reason:page.reason}}, debug});
    else await store.set({debug});
    return;
  }
  // Version 1 keys depended on page order. Establish one new baseline per upgraded target.
  const st = data.st?.schema === 2 && data.st.url === CONFIG.TARGET_URL ? data.st :
    {schema:2, url:CONFIG.TARGET_URL, shows:[], bad:0, beat:now, lastGood:0};
  const messages = [];
  st.attempt = {at:now, status:page.status, reason:page.reason || "", count:page.shows?.length || 0};
  if (page.status === "VERIFIED") {
    const initial = !st.lastGood;
    const compared = BMS.reconcile(st.shows, page.shows, CONFIG, now, initial);
    st.shows = compared.shows;
    st.lastGood = now;
    st.bad = 0;
    messages.push(...BMS.movieMessages(compared.changes, CONFIG));
    if (initial && !messages.length) messages.push(healthMessage(st, "Watching · no matching shows", 3));
  } else {
    st.bad++;
    if (st.bad === 1 || st.bad % 12 === 0 || manual) messages.push(healthMessage(st, healthNames[page.status], 4));
  }
  const beatDue = CONFIG.HEARTBEAT_HOURS && now - st.beat >= CONFIG.HEARTBEAT_HOURS * 3600000;
  if (!messages.length && (manual || beatDue)) {
    const title = page.status === "VERIFIED" ? (manual ? "Check complete" : "Still watching") : healthNames[page.status];
    messages.push(healthMessage(st, title, page.status === "VERIFIED" ? 2 : 4));
  }
  if (beatDue || !data.st?.lastGood && st.lastGood) st.beat = now;
  const outbox = data.outbox || [];
  const phoneEnabled = CONFIG.NTFY_TOPIC && CONFIG.NTFY_TOPIC !== "CHANGE-ME";
  const entries = messages.map(message => ({id:crypto.randomUUID(), message, topic:CONFIG.NTFY_TOPIC}));
  if (phoneEnabled) outbox.push(...entries);
  const debug = {at:new Date(now).toISOString(), status:page.status, reason:page.reason || "", url:page.url || "",
    source:page.source || "", count:st.attempt.count, lastVerified:st.lastGood ? new Date(st.lastGood).toISOString() : null,
    first:page.shows?.slice(0, 8) || [], awaitingRemoval:st.shows.filter(s => s.missing).length};
  await store.set({st, debug, outbox});
  if (outbox.length) await scheduleRetry(data.delivery || {});
  await chrome.action.setBadgeText({text:page.status === "VERIFIED" ? String(st.attempt.count) : "!"});
  for (const entry of entries) {
    try { await chrome.notifications.create(entry.id, {type:"basic", iconUrl:"icon.png",
      title:entry.message.title, message:entry.message.message.slice(0, 300)}); }
    catch (err) { console.warn("Desktop notification:", err.message); }
  }
}

async function scheduleRetry(delivery) {
  // Also leave a wake-up behind before attempting a send, in case the MV3 worker stops.
  const when = Math.max(Date.now() + 30000, delivery.nextTry || 0);
  const alarm = await chrome.alarms.get(RETRY);
  if (!alarm || alarm.scheduledTime > when + 1000 || alarm.scheduledTime < (delivery.nextTry || 0) - 1000) {
    await chrome.alarms.create(RETRY, {when});
  }
}
function retryAfter(value, now) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  return Math.max(0, Date.parse(value) - now) || 0;
}
async function flushPhone() {
  let {outbox = [], delivery = {}} = await store.get(["outbox", "delivery"]);
  if (!outbox.length) { await chrome.alarms.clear(RETRY); return; }
  await scheduleRetry(delivery);
  if (Date.now() < (delivery.nextTry || 0)) return;
  // Limit a single event's work, leaving the remainder durable for the retry alarm.
  for (let sent = 0; outbox.length && sent < 12; sent++) {
    const entry = outbox[0];
    let delay = 0;
    try {
      const response = await fetch("https://ntfy.sh/", {method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({topic:entry.topic, ...entry.message}), signal:AbortSignal.timeout(10000)});
      if (!response.ok) {
        delay = retryAfter(response.headers.get("Retry-After"), Date.now());
        throw new Error("ntfy returned HTTP " + response.status);
      }
    } catch (err) {
      const attempts = (delivery.attempts || 0) + 1;
      const backoff = Math.min(3600000, 60000 * 2 ** Math.min(attempts - 1, 6));
      delivery = {...delivery, attempts, lastError:err.message, nextTry:Date.now() + Math.max(backoff, delay)};
      await store.set({delivery});
      await scheduleRetry(delivery);
      return;
    }
    outbox = outbox.slice(1);
    delivery = {attempts:0, lastError:"", lastAccepted:Date.now(), nextTry:0};
    await store.set({outbox, delivery});
  }
  if (outbox.length) await scheduleRetry(delivery);
  else await chrome.alarms.clear(RETRY);
}

async function check(manual) {
  let tabId, page;
  try {
    const tab = await chrome.tabs.create({url:CONFIG.TARGET_URL, active:false});
    tabId = tab.id;
    page = await readPage(tabId);
  } catch (err) { page = {status:"ERROR", reason:err.message}; }
  finally {
    if (tabId != null) {
      try { await chrome.tabs.remove(tabId); } catch { /* The user may have closed the tab. */ }
    }
  }
  await record(page, manual);
  await flushPhone();
}
