BMS Show Watcher 1.0 — one extension, many cinemas and dates, shareable queues

WHAT CHANGED FROM THE FOUR SEPARATE FOLDERS
One extension replaces all of them. Cinemas and dates are "trackers" you add on a settings page (no editing files, no
reloading). Alerts go to "queues". A queue is one ntfy topic with its own rules: what it sends, which trackers it covers, an
optional keyword filter and an optional end time. Share a queue with friends; keep a private one for yourself.

MOVING OVER
1. chrome://extensions: remove (or switch off) the four old Show Watcher extensions, so nothing is checked twice.
2. Load unpacked and pick this BMS-WATCHER folder. Keep the folder where it is; Chrome reads the extension from it.
3. Extension icon, then Settings (or Details, then Extension options). Click Import and choose bms-watcher-settings.json.
   It brings in your four trackers, your two existing topics (PRASADS and ALLU) and a new private Maintenance queue.
4. In the ntfy app, subscribe to the new Maintenance topic: on the Maintenance card press "Copy invite" (or copy the topic shown
   on the card) and add it in the app. Your existing PRASADS and ALLU subscriptions keep working.
5. Click "Send test" on each queue to confirm it arrives.
Treat bms-watcher-settings.json like a password file: it holds your private topic names.

WHO GETS WHAT
  New shows and bookings opening   A show is added, a listed show becomes bookable, or a sold-out show reopens. Loud (priority 3–5).
  Changes                          Availability moves (Available to Fast filling), edits, removals. Quiet (priority 2).
  Full schedule on first load      The list of current shows when a tracker is first read. Quiet.
  Health                           One summary every few hours, plus errors (BookMyShow blocking a check, wrong page, repeated
                                   failures) and "back to normal". Errors are loud, the summary is silent.
Defaults: shareable queues get "new" only; Maintenance gets the other three. A date that is not open yet is not an error. When it
opens, what appears is reported as new shows. A date that was already open when you added it starts with a quiet baseline.

DAY TO DAY
Add a cinema/date: Settings, Trackers, paste the BookMyShow cinema link with the date selected. "Days to watch" adds that date and
the following ones. Tick which queues should get its alerts. Trackers whose date has passed stop being checked on their own.
Share a queue: create "+ Shareable queue", choose its trackers, optionally set "Only shows matching" (e.g. avengers, pcx) and an
end time, press "Copy invite" and send the text. The invite has the topic, an ntfy:// link for Android and a web link.
End it: set "Ends at" (or "End now"). At that time the queue sends one goodbye message and stops; you get a note in Maintenance, and
a day before the end. Extending the end time later brings it back. "Active" off pauses without a goodbye. "Rotate topic" gives a
new topic, so anyone holding the old one hears nothing more.
Check right now: click the extension icon, then "Check all now". It also sends a summary to the health queues.

LIMITS
Chrome must be running and the computer awake. Checking every few minutes is fine; much faster makes BookMyShow more likely to
show a verification page (the watcher backs off for 15 minutes when that happens). If an alert opens the BookMyShow app on today's
date, turn off Open by default, "Open supported links" for BookMyShow in your phone's app settings.
Anyone who knows a topic name can read it, and ntfy topics cannot be revoked on the ntfy side. Ending a queue stops this extension
sending to it; if you might ever reuse a topic for someone else, rotate it.
Only the watcher on your computer decides when a queue ends. If the computer is off at the end time, the goodbye is sent when it
next runs, and nothing is sent to that queue in the meantime.

IF SOMETHING LOOKS WRONG
chrome://extensions, BMS Show Watcher, "service worker", Console:
  await chrome.storage.local.get(["tstate","delivery","outbox"])
tstate holds each tracker's latest result and the first few shows it parsed; delivery shows the last ntfy error; outbox is any
message not accepted yet. A badge of ! on the icon means a tracker's last check failed.
