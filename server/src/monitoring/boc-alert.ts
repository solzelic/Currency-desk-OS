/* Tell the desk when the Bank of Canada pull fails, or when the newest
   date on file is 6 or more calendar days old (CD-146, #631).

   The words are fixed. Nothing from the feed is copied in. The caller
   asks only when boc_feed has just moved into that state, so a second
   process does not send the same note. This does not use the
   server-error mail cap. Recipients are ERROR_ALERT_EMAILS, or
   PLATFORM_ADMIN_EMAILS when that is unset. */
import type { Db } from "../db/index.js";
import { sendEmail } from "../email.js";
import { esc } from "../emails/design.js";
import { alertRecipients, recordServerError } from "./errors.js";

export type BocAlertKind = "failed" | "date_gap";

const environmentName = () =>
  process.env.STAGING === "1" ? "staging" : process.env.NODE_ENV === "production" ? "live" : process.env.NODE_ENV ?? "development";

const TEXT: Record<BocAlertKind, { subject: string; body: string }> = {
  failed: {
    subject: "Bank of Canada rate pull failed",
    body: "The Bank of Canada pull failed. The shop's board mid is used for the lines. The last good Bank rate stays on file. A deal is not blocked.",
  },
  date_gap: {
    subject: "Bank of Canada rate is 6 days old",
    body: "The newest Bank of Canada date is 6 or more days old. The shop's board mid is used for the lines. A deal is not blocked.",
  },
};

export async function notifyBocFeed(db: Db, kind: BocAlertKind, now = Date.now()): Promise<boolean> {
  const error = new Error(kind);
  error.name = kind === "failed" ? "BocPullFailed" : "BocDateGap";
  await recordServerError(db, { kind: "job", where: "boc-sync", error }, now, false);
  const to = alertRecipients();
  if (!to.length) return false;
  const environment = environmentName();
  const note = TEXT[kind];
  const subject = `[CurrencyDesk ${environment}] ${note.subject}`.slice(0, 180);
  const text = [
    note.body,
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
