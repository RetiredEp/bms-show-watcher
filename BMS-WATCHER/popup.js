"use strict";
const $ = sel => document.querySelector(sel);
function line(cls, ...kids) {
  const el = document.createElement("div");
  el.className = cls;
  for (const k of kids) el.append(k);
  return el;
}
async function render() {
  const { config, tstate = {} } = await chrome.storage.local.get(["config", "tstate"]);
  const cfg = HUB.normalizeConfig(config).config;
  const now = Date.now();
  const live = cfg.trackers.filter(t => t.enabled && !HUB.isPast(t, now));
  const active = cfg.queues.filter(q => HUB.isActive(q, now)).length;
  $("#summary").textContent = live.length + " tracker" + (live.length === 1 ? "" : "s") + " · " + active + " active queue" + (active === 1 ? "" : "s");
  const rows = live.map(t => {
    const a = tstate[t.id]?.attempt;
    let text = "Not checked yet", cls = "mute";
    if (a?.status === "VERIFIED") { text = "✓ " + HUB.plural(a.count, "show") + " · " + HUB.ago(now - a.at); cls = "ok"; }
    else if (a?.status === "NOT_OPEN") { text = "Waiting for date to open"; cls = "info"; }
    else if (a) { text = "⚠ " + HUB.STATUS_TEXT[a.status] + " · " + HUB.ago(now - a.at); cls = "bad"; }
    const name = document.createElement("b");
    name.textContent = t.name + " · " + BMS.shortDay(BMS.dateOf(t.url));
    const status = document.createElement("div");
    status.className = "status " + cls;
    status.textContent = text;
    return line("trk", name, status);
  });
  $("#list").replaceChildren(...(rows.length ? rows : [line("empty", "No trackers yet. Open Settings to add a cinema page.")]));
}
$("#settings").addEventListener("click", () => { chrome.runtime.openOptionsPage(); window.close(); });
$("#check").addEventListener("click", async e => {
  const btn = e.target;
  btn.disabled = true; btn.textContent = "Checking…";
  try { await chrome.runtime.sendMessage({ type: "checkNow" }); } catch { /* the worker restarted; the result still lands in storage */ }
  btn.disabled = false; btn.textContent = "Check all now";
  render();
});
chrome.storage.onChanged.addListener((changes, area) => { if (area === "local" && (changes.tstate || changes.config)) render(); });
render();
