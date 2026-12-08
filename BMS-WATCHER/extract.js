// This function is injected into an isolated world. Keep all page-reading helpers inside it.
function extractShows(targetUrl) {
  const url = location.href;
  const result = (status, reason, extra = {}) => ({ status, reason, url, ...extra });
  const wait = reason => result("INCOMPLETE", reason);
  const clean = value => String(value ?? "").replace(/\s+/g, " ").trim();
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
  const route = /^\/cinemas\/[^/]+\/[^/]+\/buytickets\/([a-z0-9]+)(?:\/(\d{8}))?\/?$/i;
  const target = new URL(targetUrl);
  const wanted = target.pathname.match(route);
  const actual = location.pathname.match(route);
  if (/access denied|verify you are human|captcha|just a moment|attention required|unusual traffic|request blocked/i
    .test(document.title + " " + (document.body?.innerText || "").slice(0, 600))) {
    return result("BLOCKED", "BookMyShow requested verification.");
  }
  if (!wanted?.[2] || location.origin !== target.origin || actual?.[1]?.toUpperCase() !== wanted[1].toUpperCase()) {
    return result("WRONG_PAGE", "The page is for a different cinema or is not a cinema listing.");
  }
  const day = wanted[2], venue = wanted[1].toUpperCase();
  if (actual[2] && actual[2] !== day) return result("NOT_OPEN", "BookMyShow displayed a different date.");
  if (document.readyState !== "complete") return wait("Waiting for the page to load.");

  const ymd = day.slice(0,4) + "-" + day.slice(4,6) + "-" + day.slice(6);
  const compactDay = value => value.toLowerCase().replace(/\s+/g, "").replace(/([a-z])0(\d)/, "$1$2");
  const expectedDay = compactDay(new Date(ymd + "T12:00:00Z").toLocaleDateString("en-GB", {
    weekday: "short", day: "numeric", month: "short", timeZone: "UTC"
  }).replace(/,/g, ""));
  let selected = false, fullDate = false;
  for (const el of document.querySelectorAll('[aria-pressed="true"],[aria-selected="true"],[aria-current="date"]')) {
    if (!visible(el)) continue;
    const attr = el.getAttribute("data-date") || el.getAttribute("datetime") || "";
    const stamp = attr.match(/^(\d{4})-?(\d{2})-?(\d{2})$/)?.slice(1).join("") ||
      (el.getAttribute("href") || "").match(/\/buytickets\/[^/]+\/(\d{8})(?:[/?#]|$)/i)?.[1];
    const caption = compactDay(clean(el.textContent));
    if (stamp && stamp !== day || /^[a-z]{3}\d{1,2}[a-z]{3}$/.test(caption) && caption !== expectedDay) {
      return result("NOT_OPEN", "The selected day differs from the target.");
    }
    selected ||= stamp === day || caption === expectedDay;
    fullDate ||= stamp === day;
  }

  const timePattern = /\b(0?[1-9]|1[0-2]):([0-5]\d)\s*(AM|PM)/i;
  function timeCode(text) {
    const m = text.match(timePattern);
    if (!m) return "";
    const hours = Number(m[1]) % 12 + (m[3].toUpperCase() === "PM" ? 12 : 0);
    return String(hours).padStart(2, "0") + m[2];
  }
  const script = [...document.scripts].find(el => !el.src && /^\s*window\.__INITIAL_STATE__\s*=/.test(el.textContent));
  let details;
  if (script) {
    try {
      const state = JSON.parse(script.textContent.replace(/^\s*window\.__INITIAL_STATE__\s*=\s*/, "").trim().replace(/;$/, ""));
      const queries = state.venueShowtimesFunctionalApi?.queries;
      if (queries) {
        const q = queries["getShowtimesByVenue-" + venue + "-" + day];
        if (q?.status !== "fulfilled" || q.isError || q.isLoading || q.isFetching) return wait("The dated listing is incomplete.");
        details = q.data?.showDetailsTransformed;
        if (String(details?.Date) !== day || details?.Venues?.VenueCode !== venue || details.Venues.isVenueDown ||
          !Array.isArray(details.Event)) return wait("The venue or date in the listing could not be verified.");
      }
    } catch { return wait("The embedded listing could not be read."); }
  }
  if (!actual[2] && !fullDate && !(details && selected)) return wait("The selected date could not be verified.");

  const grids = [...document.querySelectorAll('[role="grid"]')].filter(visible);
  const area = grids.length === 1 ? grids[0] : document.querySelector('main,[role="main"]');
  if (grids.length > 1) return wait("Multiple visible show grids.");
  const bookingSelector = '[aria-label^="Book " i],button,[role="button"],a[href*="/seat-layout/"]';
  const buttons = area ? [...area.querySelectorAll(bookingSelector)].filter(el => {
    if (!visible(el) || el.closest('footer,nav,aside')) return false;
    const time = el.getAttribute("aria-label") || clean(el.innerText);
    return /^(?:book\s+)?\d{1,2}:\d{2}\s*[ap]m/i.test(time);
  }) : [];
  const controls = [];
  for (const button of buttons) {
    if (buttons.some(other => other !== button && other.contains(button))) continue;
    let card = button.parentElement, anchor;
    while (card && card !== area.parentElement) {
      const links = [...card.querySelectorAll('a[href*="/movies/"]')].filter(a => /\/ET\d+\/?$/i.test(new URL(a.href).pathname));
      const ids = new Set(links.map(a => new URL(a.href).pathname.match(/ET\d+\/?$/i)[0].replace("/", "").toUpperCase()));
      if (ids.size) {
        if (ids.size === 1) anchor = links.find(a => clean(a.textContent)) || links[0];
        break;
      }
      if (card === area) break;
      card = card.parentElement;
    }
    if (!anchor) return wait("A screening has no unambiguous movie section.");
    const event = new URL(anchor.href).pathname.match(/(ET\d+)\/?$/i)[1].toUpperCase();
    const seatLink = button.closest('a[href*="/seat-layout/"]') || button.querySelector('a[href*="/seat-layout/"]');
    const seat = seatLink && new URL(seatLink.href).pathname.match(/\/seat-layout\/(ET\d+)\/([^/]+)\/(\d+)\/(\d{8})\/?$/i);
    if (seat && (seat[1].toUpperCase() !== event || seat[2].toUpperCase() !== venue || seat[4] !== day)) {
      return wait("A booking link belongs to another listing.");
    }
    const sid = seat?.[3] || button.dataset.sessionId || "";
    const aria = button.getAttribute("aria-label") || "";
    const time = timeCode(aria || clean(button.innerText));
    // Join text nodes so split spans such as "08:00", "AM", "PCX Screen" stay distinct.
    const words = [], walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) words.push(walker.currentNode.nodeValue);
    const text = clean(words.join(" "));
    if (!time || timeCode(text) && timeCode(text) !== time) return wait("Showtime text disagrees with its booking control.");
    const tag = clean(text.replace(/^(?:Book\s+)?\d{1,2}:\d{2}\s*[ap]m\s*/i, "")
      .replace(/\b(sold out|housefull|almost full|fast filling|filling fast|available)\b/ig, ""));
    const disabled = Boolean(button.closest(':disabled,[disabled],[aria-disabled="true"]'));
    const hint = [aria, text, button.getAttribute("title"), button.getAttribute("data-status")].join(" ");
    let status = "Unknown";
    if (/sold[\s-]*out|housefull/i.test(hint)) status = "Sold out";
    else if (!disabled && !/unavailable|not available|booking closed|sales closed/i.test(hint)) {
      if (/almost full/i.test(hint)) status = "Almost full";
      else if (/fast filling|filling fast/i.test(hint)) status = "Fast filling";
      else if (/\bavailable\b/i.test(hint)) status = "Available";
    }
    // Language and format normally sit between the movie title and its first control.
    const range = document.createRange();
    range.setStartAfter(anchor);
    const first = buttons.find(b => card.contains(b)) || button;
    range.setEndBefore(first);
    const variant = clean(range.toString()).replace(/^,\s*/, "").slice(0, 100);
    controls.push({ sid, event, time, tag, disabled, status, movie: clean(anchor.textContent), variant });
  }

  if (!controls.length && !details) {
    const empty = document.querySelector('main,[role="main"],[role="grid"]');
    if (!empty || !/no (?:shows|showtimes|screenings) (?:available|scheduled|found)/i.test(empty.innerText)) {
      return wait("No confirmed show grid or empty-listing message.");
    }
  }
  const shows = [];
  if (details) {
    const buckets = new Map();
    for (const c of controls) {
      const key = c.event + "|" + c.time;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(c);
    }
    const ids = new Set();
    for (const movie of details.Event) {
      if (!clean(movie.EventTitle) || !movie.ChildEvents?.length) return wait("A movie section is incomplete.");
      for (const v of movie.ChildEvents) {
        if (!v.ShowTimes?.length || !v.EventCode) return wait("A movie variant is incomplete.");
        for (const s of v.ShowTimes) {
          const rawTime = clean(s.ShowTimeCode);
          const time = /^\d{3,4}$/.test(rawTime) ? rawTime.padStart(4, "0") : "";
          if (String(s.ShowDateCode) !== day || !/^(?:[01]\d|2[0-3])[0-5]\d$/.test(time)) return wait("A session has an invalid date or time.");
          const tag = clean(s.Attributes), subtitle = clean(s.SessionSubTitleAcronym);
          const list = buckets.get(v.EventCode + "|" + time) || [];
          const matches = list.filter(c => (!c.sid || !s.SessionId || c.sid === String(s.SessionId)) &&
            [tag, clean(subtitle + " " + tag)].some(t => t.toLowerCase() === c.tag.toLowerCase()));
          if (!matches.length) return wait("The displayed screenings and embedded listing disagree.");
          const c = matches[0];
          // Identically labelled controls may have different booking states.
          const peers = c.sid ? [c] : controls.filter(x => x.event === c.event && x.time === c.time && x.tag === c.tag);
          const enabled = peers.every(x => !x.disabled);
          list.splice(list.indexOf(c), 1);
          let status = ({0:"Sold out",1:"Almost full",2:"Fast filling",3:"Available"})[s.AvailStatus] || "Unknown";
          if (status !== "Sold out" && !enabled) status = "Unknown";
          const sid = clean(s.SessionId) || c.sid;
          if (sid && ids.has(sid)) return wait("Duplicate session identifiers.");
          if (sid) ids.add(sid);
          shows.push({ sid, group: clean(movie.EventGroup), movie: clean(movie.EventTitle), event: v.EventCode, time,
            variant: clean([v.EventLanguage, v.EventDimension].filter(Boolean).join(" ")), screen: clean(s.ScreenName), tag, status });
        }
      }
    }
    if (shows.length !== controls.length) return wait("The page has only rendered part of the listing.");
    if (!shows.length && !area && !/no (?:shows|showtimes|screenings) (?:available|scheduled|found)/i.test(document.body.innerText)) {
      return wait("Waiting for the empty listing to render.");
    }
  } else {
    const ids = new Set();
    for (const c of controls) {
      if (!c.movie) return wait("Missing movie title.");
      if (c.sid && ids.has(c.sid)) return wait("Duplicate session identifiers.");
      if (c.sid) ids.add(c.sid);
      shows.push({sid:c.sid, group:"", movie:c.movie, event:c.event, time:c.time, variant:c.variant, screen:"", tag:c.tag, status:c.status});
    }
  }
  return result("VERIFIED", "", { shows, source: details ? "venue data and booking controls" : "booking controls" });
}
