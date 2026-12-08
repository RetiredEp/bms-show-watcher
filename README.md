# BMS Show Watcher

One Chrome extension that watches BookMyShow cinema listings in your own browser and sends alerts to your phone through ntfy. It replaces the two earlier separate extensions (Allu and Prasads, version 0.2.0).

- **Trackers** are a cinema plus a date. You add them on the settings page, so there are no files to edit and no reloading.
- **Queues** are ntfy topics with their own rules: what they send, which trackers they cover, an optional keyword filter and an optional end time. Share a queue with friends and end it whenever you like.

## Install

1. Open `chrome://extensions` and turn on Developer mode.
2. Choose **Load unpacked** and select the `BMS-WATCHER` folder. Keep the folder where it is, because Chrome reads the extension from it.
3. Click the extension icon, then **Settings**. Add a tracker by pasting the BookMyShow cinema link with the date selected, then add a queue and subscribe to its topic in the ntfy app.
4. Press **Send test** on each queue to confirm alerts arrive.

If you ran the old 0.2.0 extensions, remove or switch them off first so nothing is checked twice. Settings can be exported and imported from the settings page. The exported `bms-watcher-settings.json` contains your private topic names, so treat it like a password file. It is git-ignored.

Chrome has to be running and the computer awake for scheduled checks. See `BMS-WATCHER/README.txt` for alert types, sharing and ending queues, limits and diagnostics.
