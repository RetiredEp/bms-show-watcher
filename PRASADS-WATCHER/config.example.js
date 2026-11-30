// Edit this file, then press the reload arrow on the extension at chrome://extensions
const CONFIG = {
  CINEMA: "PRASADS",
  TARGET_URL: "https://in.bookmyshow.com/cinemas/hyderabad/prasads-multiplex-hyderabad/buytickets/PRHN/20261220",
  NTFY_TOPIC: "CHANGE-ME",      // use a long random string; ntfy.sh topics are readable by anyone who guesses the name
  INTERVAL_MIN: 10,             // minutes between checks; keep it at 10 or more
  WATCH_KEYWORDS: [],           // e.g. ["avengers", "pcx"]; empty = alert on every change
  ALERT_ON_STATUS_CHANGE: true,// also alert when a show goes fast-filling / sold out
  HEARTBEAT_HOURS: 6           // "still watching" ping so you notice if the PC slept; 0 = off
};
