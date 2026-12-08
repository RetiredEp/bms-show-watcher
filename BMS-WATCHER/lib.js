// Snapshot comparison and phone formatting. No Chrome APIs.
const BMS = (() => {
  const bookable = status => ["Available", "Fast filling", "Almost full"].includes(status);
  const fold = value => value.trim().toLowerCase();
  const dateOf = url => new URL(url).pathname.split("/").filter(Boolean).pop();
  const isoDay = day => day.slice(0, 4) + "-" + day.slice(4, 6) + "-" + day.slice(6);
  const shortDay = day => new Intl.DateTimeFormat("en-GB", { weekday:"short", day:"numeric", month:"short",
    timeZone:"UTC" }).format(new Date(isoDay(day) + "T12:00:00Z")).replace(",", "");
  const displayTime = t => String(Number(t.slice(0, 2)) % 12 || 12).padStart(2, "0") + ":" + t.slice(2) + (Number(t.slice(0, 2)) < 12 ? " AM" : " PM");
  const startTime = (day, t) => Date.parse(isoDay(day) + "T" + t.slice(0, 2) + ":" + t.slice(2) + ":00+05:30");
  const matches = (s, cfg) => !cfg.WATCH_KEYWORDS.length ||
    cfg.WATCH_KEYWORDS.some(word => fold([s.movie, s.variant, s.screen, s.tag].join(" ")).includes(fold(String(word))));
  const signature = page => JSON.stringify([page.url, page.source, page.shows.map(s => JSON.stringify(s)).sort()]);
  const sameSlot = (a, b) => a.event === b.event && a.time === b.time && fold(a.tag) === fold(b.tag) &&
    (!a.screen || !b.screen || fold(a.screen) === fold(b.screen));

  function reconcile(old, rows, cfg, now, initial) {
    const left = new Set(old), shows = [], changes = [];
    function report(kind, show, previous) {
      if (!matches(show, cfg)) return;
      const urgent = (kind === "Added" || kind === "Reopened" || kind === "Bookable") && bookable(show.status) &&
        startTime(dateOf(cfg.TARGET_URL), show.time) > now;
      changes.push({kind, show, previous, urgent});
    }
    // Consume exact session IDs first so an ID-less row cannot take another session's match.
    const known = new Map(old.filter(s => s.sid).map(s => [s.sid, s]));
    const ordered = [...rows].sort((a,b) => Number(known.has(b.sid)) - Number(known.has(a.sid)));
    for (const row of ordered) {
      let prev = known.get(row.sid);
      if (!prev || !left.has(prev)) prev = [...left].find(s => (!row.sid || !s.sid) && sameSlot(s, row));
      const show = {...row, sid:row.sid || prev?.sid || "", group:row.group || prev?.group || "",
        screen:row.screen || prev?.screen || "", variant:row.variant || prev?.variant || "", missing:0,
        lastKnown:row.status === "Unknown" ? prev?.lastKnown || "" : row.status};
      shows.push(show);
      if (!prev) {
        report(initial ? "Current" : "Added", show);
        continue;
      }
      left.delete(prev);
      const updated = show.event !== prev.event || show.time !== prev.time || show.screen !== prev.screen ||
        show.variant !== prev.variant || show.tag !== prev.tag || show.movie !== prev.movie;
      if (cfg.ALERT_ON_STATUS_CHANGE && show.status !== prev.status) {
        let kind = "Availability";
        if (bookable(show.status) && !bookable(prev.lastKnown)) {
          kind = prev.lastKnown === "Sold out" ? "Reopened" : "Bookable";
        }
        if (updated && kind === "Availability") kind = "Updated";
        report(kind, show, prev);
      } else if (updated) report("Updated", show, prev);
    }
    for (const prev of left) {
      if (prev.missing) report("Removed", prev);
      else shows.push({...prev, missing:1});
    }
    return {shows, changes};
  }

  const names = {Current:"current", Added:"added", Removed:"removed", Reopened:"reopened",
    Bookable:"now bookable", Updated:"updated", Availability:"availability changed"};
  const bytes = value => new TextEncoder().encode(value).length;
  function limited(value, length) {
    const chars = Array.from(value);
    return chars.length <= length ? value : chars.slice(0, length - 1).join("") + "…";
  }
  function mobileLabels(show) {
    const variant = show.variant.replace(/MS[- ]Infinity Vsn\s+3d/ig, "Infinity Vision 3D");
    const tags = show.tag.split("/").map(s => s.trim()).filter(t => t && !fold(variant).includes(fold(t))).join("/");
    const screen = show.screen.replace(/^SCREEN\s+(\d+)$/i, "Scr $1");
    return [...new Set([variant, tags, screen].filter(Boolean))].map(label => limited(label, 90));
  }
  function movieMessages(changes, cfg) {
    const groups = new Map();
    for (const change of changes) {
      const show = change.show, key = show.group || fold(show.movie);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(change);
    }
    const messages = [];
    for (const group of groups.values()) {
      group.sort((a,b) => a.show.time.localeCompare(b.show.time) || a.show.variant.localeCompare(b.show.variant));
      const counts = new Map();
      for (const {kind} of group) counts.set(kind, (counts.get(kind) || 0) + 1);
      const day = shortDay(dateOf(cfg.TARGET_URL));
      const noun = group.length === 1 ? "show" : "shows";
      let summary = [...counts].map(([kind,count]) => count + " " + names[kind]).join(" · ");
      if (counts.size === 1) {
        const kind = group[0].kind;
        if (kind === "Current") summary = group.length + " current " + noun;
        else if (kind === "Availability") summary = "Availability changed · " + group.length + " " + noun;
        else summary = group.length + " " + noun + " " + names[kind];
      }
      const header = summary + " · " + day;
      const title = cfg.CINEMA + " · " + limited(group[0].show.movie, 80);
      const batches = [[header]];
      for (const {kind, show, previous} of group) {
        const parts = [displayTime(show.time)];
        parts.push(...mobileLabels(show));
        if (previous && previous.time !== show.time) parts[0] = displayTime(previous.time) + " → " + parts[0];
        const status = previous && previous.status !== show.status ? previous.status + " → " + show.status : show.status;
        parts.push(status);
        let line = parts.join(" · ");
        if (counts.size > 1) line = kind + " · " + line;
        let batch = batches[batches.length - 1];
        if (bytes([...batch, line].join("\n")) > 3000) { batch = [header]; batches.push(batch); }
        batch.push(line);
      }
      const priority = group.some(c => c.urgent) ? 5 : 3;
      batches.forEach((batch, i) => messages.push({title: title + (batches.length > 1 ? " (" + (i+1) + "/" + batches.length + ")" : ""),
        message:batch.join("\n"), priority, click:cfg.TARGET_URL}));
    }
    return messages;
  }
  return {dateOf, shortDay, matches, signature, reconcile, movieMessages};
})();

if (typeof module !== "undefined") module.exports = BMS;
