# CurrencyDesk status

A public page that says whether CurrencyDesk is up, and how it has been
over the last 90 days.

| Path | What it is |
| --- | --- |
| `status/targets.json` | What is checked: the address, what a good answer looks like, the name the page shows |
| `status/check.mjs` | The check. Asks each address, folds the answers into `summary.json`. No dependencies |
| `status/site/` | The page: `index.html`, `status.css`, `status.js`, `config.js` and its fonts |
| `.github/workflows/status.yml` | Runs the check every five minutes and publishes the page |
| `status/tests/check.test.mjs` | The check's arithmetic, with no network: `node --test status/tests/check.test.mjs` |

## How it works

- The check runs on GitHub's machines, outside our own server, so it can
  say the desk is down when the desk cannot answer at all.
- It writes one file, `summary.json`, to the `status-data` branch. The
  page reads that file from `raw.githubusercontent.com`.
- The page is copied into the `gh-pages` branch under `status/`, beside
  the prototype that branch already serves. Nothing else on that branch
  is touched.
- One failed check is counted against the day. Two in a row open an
  incident, which starts at the first failure. The first good check
  closes it.
- `Database` and `Market rate feed` read `GET /api/status`. Until the
  live server has that route they show "Not reported yet" and are left
  out of the headline.

## Changing what is checked

Edit `status/targets.json`. A component that is removed disappears from
the page on the next check; its past days are kept until they age out.

## Limits

- GitHub may start a scheduled run late, so a check can be some minutes
  apart from the one before. The page says when it was last checked and
  says so plainly if the check has stopped for half an hour.
- GitHub turns a schedule off after 60 days with no commit to the
  repository. Any commit turns it back on.
- The check comes from one place. It cannot tell a shop whose own
  internet is down from a shop that is fine.
