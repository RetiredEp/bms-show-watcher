BMS Show Watcher 0.2.0

Install or upgrade
1. In the ntfy mobile app, subscribe to the exact NTFY_TOPIC from config.js on the default ntfy.sh server. The two cinemas have different random topics. Keep the names private.
2. Open chrome://extensions. For an existing installation, click Reload on the extension already loaded from this folder. For a first installation, enable Developer mode and choose Load unpacked. Select this folder.
3. The first alarm is about 30 seconds after installation if there is no existing alarm. Click the extension icon to check immediately. The first verified read sends a normal-priority schedule for each matching movie. Subsequent checks send changes. An ordinary reload keeps the baseline.
4. Chrome must be running and the computer awake for regular checks. The default is every 10 minutes. Sleeping or closing the browser can delay or miss an opening.

Phone alerts
Each title names the cinema and movie. The first body line gives the change count and cinema date. Each following line gives one screening, including time, presentation, room and known availability. Long updates are split into numbered parts. Tap a message to open the cinema listing. All times are local to Hyderabad.
Newly bookable future screenings and confirmed reopenings receive priority 5. Baselines, removals and other changes use normal priority. A listing alone does not establish seat availability. Unknown means the page did not give sufficient evidence.
Update TARGET_URL to change the watched day. Set WATCH_KEYWORDS to match movie, language, format or room. Set ALERT_ON_STATUS_CHANGE to false to disable availability-only alerts. HEARTBEAT_HOURS defaults to 6; 0 disables heartbeats. Reload after configuration changes.

Checks and recovery
The extension compares two settled reads. One missing screening must be absent on a second successful check before a removal is reported. A blocked, redirected or unfinished listing preserves the previous verified shows. If BookMyShow requests verification, open the cinema link in your own Chrome profile.
The current snapshot and pending phone messages are saved together. ntfy failures are retried with backoff including after a worker restart. A server acknowledgement means ntfy accepted the message. If the network drops during acknowledgement, a retry can deliver a duplicate.
To inspect health, open the extension's service worker console from chrome://extensions and run:
  const {debug, delivery, outbox = []} = await chrome.storage.local.get(["debug","delivery","outbox"]); console.log({debug, delivery, pendingPhone:outbox.length})
This shows the latest attempt, last verified read, pending count and most recent delivery error without displaying the private topics. A badge of ! indicates an unverified check.
