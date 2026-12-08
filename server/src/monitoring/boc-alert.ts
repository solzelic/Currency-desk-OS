/* Tell the desk when the Bank of Canada pull fails, or when the newest
   date on file is 6 or more calendar days old (CD-146, #631).

   The recipients are the same list as a server error:
   ERROR_ALERT_EMAILS, or PLATFORM_ADMIN_EMAILS when that is unset.
   These notes are sent on staging as well as live. A staging process
   is where the pull has to keep running, and a silent failure there
   is the failure this exists to catch. Other server-error mail is
   unchanged. Nothing in the note is a secret or a customer fact. */
import type { Db } from "../db/index.js";
import { sendEmail } from "../email.js";
import { esc } from "../emails/design.js";
import { alertRecipients, recordServerError, shouldAlert } from "./errors.js";

export type BocAlert = { kind: "failed" | "date_gap"; detail: string };

const environmentName = () =>
  process.env.STAGING === "1" ? "staging" : process.env.NODE_ENV === "production" ? "live" : process.env.NODE_ENV ?? "development";

export async function notifyBocFeed(db: Db, event: BocAlert, now = Date.now()): Promise<boolean> {
  const name = event.kind === "failed" ? "BocPullFailed" : "BocDateGap";
  const error = new Error(event.kind);
  error.name = name;
  await recordServerError(db, { kind: "job", where: "boc-sync", error }, now, false);
  const fingerprint = event.kind === "failed" ? "boc-pull-failed" : "boc-date-gap";
  const to = alertRecipients();
  if (!to.length || !shouldAlert(fingerprint, now)) return false;
  const environment = environmentName();
  const subject = (event.kind === "failed"
    ? `[CurrencyDesk ${environment}] Bank of Canada rate pull failed`
    : `[CurrencyDesk ${environment}] Bank of Canada rate is 6 days old`).slice(0, 180);
  const text = [
    event.kind === "failed"
      ? "The Bank of Canada daily rate pull failed. The last good rates stay on file. A deal is not blocked."
      : "The newest Bank of Canada date on file is 6 or more calendar days old.",
    "",
    event.detail,
    "",
    `Environment: ${environment}`,
    "The admin panel's health page shows the last pull and the newest Bank of Canada date.",
  ].join("\n");
  const html = `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px;line-height:1.55;color:#17140F;white-space:pre-wrap">${esc(text)}</pre>`;
  for (const address of to) {
    void sendEmail(address, subject, { text, html }).catch(() => undefined);
  }
  return true;
}
