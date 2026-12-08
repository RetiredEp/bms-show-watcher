// Trackers, queues, routing, expiry and health digests. Pure logic: no Chrome APIs, so it runs in Node tests.
// Needs lib.js (BMS) loaded first.
(function (root) {
  "use strict";
  const HOUR = 3600e3, DAY = 24 * HOUR, IST = 5.5 * HOUR;

  // What a queue can receive.
  const CATS = ["new", "changes", "baseline", "health"];
  const CAT_TEXT = {
    new: "new shows and bookings opening",
    changes: "changes to listed shows (availability, edits, removals)",
    baseline: "the full schedule when a tracker first loads",
    health: "watcher health (heartbeat, errors)",
  };
  // Which BMS.reconcile change kinds belong to which category.
  const KIND_CAT = { Added: "new", Reopened: "new", Bookable: "new", Availability: "changes", Updated: "changes", Removed: "changes", Current: "baseline" };

  const TOPIC_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const PATH_RE = /^\/cinemas\/([^/]+)\/([^/]+)\/buytickets\/([a-z0-9]+)\/(\d{8})\/?$/i;

  const STATUS_TEXT = {
    VERIFIED: "Verified", NOT_OPEN: "Waiting for date to open", BLOCKED: "Blocked by BookMyShow",
    WRONG_PAGE: "Wrong cinema page", INCOMPLETE: "Listing incomplete", ERROR: "Check failed",
  };

  // ---- small helpers -------------------------------------------------------------------
  const pad = n => String(n).padStart(2, "0");
  const istDay = ms => { const d = new Date(ms + IST); return String(d.getUTCFullYear()) + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()); };
  const dayOf = url => (String(url).match(/\/(\d{8})\/?$/) || [])[1] || "";
  const isPast = (t, now) => dayOf(t.url) < istDay(now);
  const clean = v => String(v ?? "").replace(/\s+/g, " ").trim();
  const hex = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), b => b.toString(16).padStart(2, "0")).join("");
  const newId = prefix => prefix + "_" + hex(4);
  const slug = s => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const randomTopic = name => "bms-" + (slug(name).slice(0, 16) || "q") + "-" + hex(16);
  const fmtIST = ms => new Date(ms).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " IST";
  const ago = ms => {
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 1) return "just now";
    if (m < 90) return m + " min ago";
    if (m < 36 * 60) return Math.round(m / 60) + " h ago";
    return Math.round(m / 1440) + " d ago";
  };
  const left = ms => {
    const m = Math.max(0, Math.round(ms / 60000));
    if (m < 90) return m + " min";
    if (m < 48 * 60) return Math.round(m / 60) + " h";
    return Math.round(m / 1440) + " d";
  };
  const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");
  const keywordList = v => (Array.isArray(v) ? v : String(v ?? "").split(","))
    .map(clean).filter(Boolean).slice(0, 20);

  // ---- BookMyShow links ----------------------------------------------------------------
  function validDay(s) {
    const y = +s.slice(0, 4), m = +s.slice(4, 6), d = +s.slice(6);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }
  function parseTrackerUrl(raw) {
    let u;
    try { u = new URL(clean(raw)); } catch { return { ok: false, error: "That is not a valid link." }; }
    if (u.protocol !== "https:" || u.hostname !== "in.bookmyshow.com") {
      return { ok: false, error: "Use a link from in.bookmyshow.com." };
    }
    const m = u.pathname.match(PATH_RE);
    if (!m) return { ok: false, error: "Open the cinema's page on BookMyShow, pick the date, then copy that link. It ends like …/buytickets/CODE/20261220." };
    if (!validDay(m[4])) return { ok: false, error: "The date at the end of the link is not a real date." };
    return { ok: true, url: u.origin + u.pathname.replace(/\/$/, ""), city: m[1], slug: m[2], venue: m[3].toUpperCase(), day: m[4] };
  }
  function suggestName(slugText) {
    const w = String(slugText).split("-").filter(Boolean);
    const name = w.length > 1 && w[0].length <= 3 ? w[0] + " " + w[1] : (w[0] || "CINEMA");
    return name.toUpperCase();
  }
  function addDays(url, n) {
    const p = parseTrackerUrl(url);
    const d = new Date(Date.UTC(+p.day.slice(0, 4), +p.day.slice(4, 6) - 1, +p.day.slice(6) + n));
    return p.url.replace(/\d{8}$/, String(d.getUTCFullYear()) + pad(d.getUTCMonth() + 1) + pad(d.getUTCDate()));
  }

  // ---- config --------------------------------------------------------------------------
  function starterConfig() {
    return normalizeConfig({
      queues: [{ name: "Maintenance", topic: randomTopic("maintenance"), get: ["changes", "baseline", "health"], auto: true }],
    }).config;
  }
  function normalizeConfig(raw) {
    const problems = [];
    const src = raw && typeof raw === "object" ? raw : {};
    const num = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
    const cfg = {
      v: 1, intervalMin: num(src.intervalMin, 2, 60, 5), heartbeatHours: num(src.heartbeatHours, 0, 168, 6),
      desktop: src.desktop !== false, trackers: [], queues: [],
    };
    const goodId = (id, seen) => typeof id === "string" && /^[\w-]{1,40}$/.test(id) && !seen.has(id);
    const seenT = new Set();
    for (const t of Array.isArray(src.trackers) ? src.trackers : []) {
      const p = parseTrackerUrl(t?.url);
      if (!p.ok) { problems.push("Tracker skipped: " + p.error); continue; }
      const id = goodId(t.id, seenT) ? t.id : newId("t");
      seenT.add(id);
      cfg.trackers.push({
        id, name: clean(t.name).slice(0, 30) || suggestName(p.slug), url: p.url, keywords: keywordList(t.keywords),
        enabled: t.enabled !== false, everyMin: t.everyMin == null || t.everyMin === "" ? null : num(t.everyMin, 2, 120, null),
      });
    }
    const seenQ = new Set();
    for (const q of Array.isArray(src.queues) ? src.queues : []) {
      const topic = clean(q?.topic);
      if (!TOPIC_RE.test(topic)) { problems.push("Queue \"" + clean(q?.name) + "\" skipped: the topic must be 1–64 letters, digits, - or _."); continue; }
      const id = goodId(q.id, seenQ) ? q.id : newId("q");
      seenQ.add(id);
      const get = CATS.filter(c => Array.isArray(q.get) && q.get.includes(c));
      const until = Number(q.until);
      cfg.queues.push({
        id, name: clean(q.name).slice(0, 30) || "Queue", topic, get: get.length ? get : ["new"], keywords: keywordList(q.keywords),
        trackers: (Array.isArray(q.trackers) ? q.trackers : []).filter((x, i, a) => seenT.has(x) && a.indexOf(x) === i),
        auto: q.auto === true, enabled: q.enabled !== false, until: Number.isFinite(until) && until > 0 ? Math.round(until) : null,
      });
    }
    return { config: cfg, problems };
  }

  // ---- queue state ---------------------------------------------------------------------
  const isActive = (q, now) => q.enabled && (!q.until || now < q.until);
  function queueStatus(q, now) {
    if (!q.enabled) return { state: "paused", text: "Paused" };
    if (q.until && now >= q.until) return { state: "ended", text: "Ended " + ago(now - q.until) };
    if (q.until) return { state: "timed", text: "Ends in " + left(q.until - now) };
    return { state: "active", text: "Active" };
  }
  const queuesFor = (cfg, trackerId, cat, now) =>
    cfg.queues.filter(q => isActive(q, now) && q.get.includes(cat) && q.trackers.includes(trackerId));
  const healthQueues = (cfg, trackerId, now) =>
    cfg.queues.filter(q => isActive(q, now) && q.get.includes("health") && (trackerId == null || q.trackers.includes(trackerId)));

  // ---- messages ------------------------------------------------------------------------
  // Change messages for one tracker, split per queue so each queue only gets what it asked for.
  function planChanges(changes, tracker, cfg, now) {
    const entries = [];
    const base = { CINEMA: tracker.name, TARGET_URL: tracker.url };
    for (const cat of ["new", "changes", "baseline"]) {
      const ofCat = changes.filter(c => KIND_CAT[c.kind] === cat);
      if (!ofCat.length) continue;
      for (const q of queuesFor(cfg, tracker.id, cat, now)) {
        const mine = ofCat.filter(c => BMS.matches(c.show, { WATCH_KEYWORDS: q.keywords }));
        if (!mine.length) continue;
        for (const message of BMS.movieMessages(mine, base)) {
          if (cat !== "new") message.priority = Math.min(message.priority, 2); // quiet: shade only, no sound
          else if (message.priority >= 5) message.tags = ["tada"];
          entries.push({ queueId: q.id, topic: q.topic, cat, message, notify: cat === "new" });
        }
      }
    }
    return entries;
  }

  function healthEntries(cfg, now, trackerId, message, notify) {
    return healthQueues(cfg, trackerId, now).map(q => ({ queueId: q.id, topic: q.topic, cat: "health", message, notify: !!notify }));
  }

  function errorMessage(tracker, st, page) {
    const day = BMS.shortDay(BMS.dateOf(tracker.url));
    const lines = [day + " · " + STATUS_TEXT[page.status], page.reason || ""];
    lines.push("Last verified · " + (st.lastGood ? fmtIST(st.lastGood) : "never"));
    if (page.status === "BLOCKED") lines.push("Open the cinema page once in this Chrome profile and clear the check.");
    return { title: tracker.name + " · " + STATUS_TEXT[page.status], message: lines.filter(Boolean).join("\n"), priority: 4, tags: ["warning"], click: tracker.url };
  }
  function recoveredMessage(tracker, st) {
    return { title: tracker.name + " · back to normal", message: BMS.shortDay(BMS.dateOf(tracker.url)) + "\n" + (st.attempt?.count ?? 0) + " screenings parsed",
      priority: 2, tags: ["white_check_mark"], click: tracker.url };
  }

  // One digest per health queue: every tracker in it, plus any queue that is about to end.
  function digestMessage(cfg, tstate, now, queue, manual) {
    const lines = [];
    let bad = 0;
    for (const t of cfg.trackers) {
      if (!queue.trackers.includes(t.id) || !t.enabled || isPast(t, now)) continue;
      const st = tstate[t.id], a = st?.attempt;
      const head = t.name + " · " + BMS.shortDay(BMS.dateOf(t.url));
      if (!a) { lines.push(head + " · not checked yet"); continue; }
      const seen = st.lastGood ? " · last OK " + ago(now - st.lastGood) : "";
      if (a.status === "VERIFIED") lines.push(head + " · ✓ " + plural(a.count, "show") + " · " + ago(now - a.at));
      else if (a.status === "NOT_OPEN") lines.push(head + " · … waiting for the date to open");
      else if (a.status === "CANCELLED") lines.push(head + " · check interrupted" + seen);
      else { bad++; lines.push(head + " · ⚠ " + STATUS_TEXT[a.status].replace(/^./, c => c.toLowerCase()) + seen); }
    }
    for (const q of cfg.queues) {
      if (q.enabled && q.until && q.until > now && q.until - now < 48 * HOUR) lines.push("Queue \"" + q.name + "\" ends in " + left(q.until - now));
    }
    if (!lines.length) lines.push("No active trackers.");
    const title = (manual ? "Check complete · " : "BMS watcher · ") + (bad ? bad + " need attention" : "all OK");
    return { title, message: lines.join("\n"), priority: bad ? 4 : manual ? 3 : 1, tags: bad ? ["warning"] : ["white_check_mark"] };
  }
  const digestEntries = (cfg, tstate, now, manual) =>
    cfg.queues.filter(q => isActive(q, now) && q.get.includes("health"))
      .map(q => ({ queueId: q.id, topic: q.topic, cat: "health", message: digestMessage(cfg, tstate, now, q, manual), notify: false }));

  function testMessage(q, cfg, now) {
    const names = cfg.trackers.filter(t => q.trackers.includes(t.id)).map(t => t.name + " " + BMS.shortDay(BMS.dateOf(t.url)));
    const lines = ["This feed is connected.", "You will get: " + q.get.map(c => CAT_TEXT[c]).join("; ") + ".",
      "Watching: " + (names.join(", ") || "nothing yet") + ".",
      q.until ? "Ends: " + fmtIST(q.until) : "No end date."];
    if (q.keywords.length) lines.splice(3, 0, "Only for: " + q.keywords.join(", ") + ".");
    return { title: "Test · " + q.name, message: lines.join("\n"), priority: 3, tags: ["eyes"] };
  }
  const endedMessage = q => ({ title: q.name + " · alerts ended", message: "This alert feed has ended. You will not get more messages here.", priority: 3, tags: ["wave"] });

  // Queue lifecycle: say goodbye once when a queue's end time passes, warn the admin a day before.
  function housekeeping(cfg, qstate, now) {
    const entries = [], next = { ...qstate };
    for (const q of cfg.queues) {
      const s = { ...(next[q.id] || {}) };
      if (q.enabled && q.until) {
        if (now >= q.until) {
          if (s.endedFor !== q.until) {
            entries.push({ queueId: q.id, topic: q.topic, cat: "final", message: endedMessage(q), notify: false });
            const note = { title: "Queue \"" + q.name + "\" ended", message: "Its end time passed and the feed was closed. Extend it in settings to reopen it.", priority: 3 };
            entries.push(...healthEntries({ ...cfg, queues: cfg.queues.filter(x => x.id !== q.id) }, now, null, note));
            s.endedFor = q.until;
          }
        } else if (q.until - now <= DAY && s.warnedFor !== q.until) {
          const note = { title: "Queue \"" + q.name + "\" ends in " + left(q.until - now), message: "Ends " + fmtIST(q.until) + ". Extend it in settings to keep it going.", priority: 3 };
          entries.push(...healthEntries({ ...cfg, queues: cfg.queues.filter(x => x.id !== q.id) }, now, null, note));
          s.warnedFor = q.until;
        }
      }
      next[q.id] = s;
    }
    for (const id of Object.keys(next)) if (!cfg.queues.some(q => q.id === id)) delete next[id];
    return { entries, qstate: next };
  }

  const every = (t, cfg) => Math.max(2, t.everyMin ?? cfg.intervalMin);
  const dueTrackers = (cfg, tstate, now, force) =>
    cfg.trackers.filter(t => t.enabled && !isPast(t, now) && (force || !(tstate[t.id]?.nextDue > now)));

  const api = { plural, CATS, CAT_TEXT, KIND_CAT, STATUS_TEXT, TOPIC_RE, HOUR, DAY, istDay, dayOf, isPast, clean, newId, randomTopic, fmtIST, ago, left,
    keywordList, parseTrackerUrl, suggestName, addDays, starterConfig, normalizeConfig, isActive, queueStatus, queuesFor, healthQueues,
    planChanges, healthEntries, errorMessage, recoveredMessage, digestMessage, digestEntries, testMessage, endedMessage, housekeeping, every, dueTrackers };
  root.HUB = api;
  if (typeof module !== "undefined") module.exports = api;
})(typeof self !== "undefined" ? self : globalThis);
