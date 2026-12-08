/* Where the status page reads its one file from. The check writes
   summary.json to the status-data branch every five minutes, and
   raw.githubusercontent.com serves it to any page that asks. */
window.STATUS_CONFIG = {
  dataUrl: "https://raw.githubusercontent.com/solzelic/Currency-desk-OS/status-data/summary.json",
  days: 90,
  /* The page reads again this often while it is open. */
  refreshSeconds: 120,
  /* A summary older than this means the check itself has stopped. */
  staleMinutes: 30,
};
