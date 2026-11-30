# BookMyShow Show Watcher

Two standalone Chrome extensions watch the Allu and Prasads cinema listings in Hyderabad. Each checks its configured date every ten minutes and sends mobile-friendly movie updates through ntfy.

## Setup

1. Choose the ALLU-WATCHER or PRASADS-WATCHER folder. Copy config.example.js to config.js inside that folder.
2. Set the target cinema date and enter a long random ntfy topic. Subscribe to that topic on ntfy.sh from your phone. Use a separate topic for each cinema.
3. Open chrome://extensions, enable Developer mode and choose Load unpacked. Select the cinema folder. Repeat for the second cinema if desired.
4. Click the toolbar icon to check immediately. Keep Chrome running and the computer awake for scheduled checks.

The first verified check sends a schedule per matching movie. Later checks report additions, confirmed removals and availability changes. Each extension compares the booking controls with embedded venue data when available, confirms removals across checks, and retries pending phone notifications after delivery failures. Closing a watcher tab skips that check.

See each folder's README.txt for settings and diagnostics. Personal config.js files are ignored by Git.
