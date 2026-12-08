# Identity check providers

Persona remains the default provider. Didit is a second provider behind the
same `IdvProvider` adapter. A shop with no row, or a row that still says
`persona`, is unchanged. Checks stay off until the owner turns them on.

Didit is sandbox only. A shop can select it only when `tenants.is_test_shop`
is true. On Render (`RENDER` exactly `true`) Didit is not selectable unless
this process is staging or `DIDIT_LIVE_ALLOWED` is exactly `1`. That variable
stays unset. A loopback `DIDIT_API_BASE` is ignored on live Render.

## Env names

Set these on the server. Do not commit values. The workflow id below is
Didit's sandbox workflow and is not a secret.

| Env | Use |
| --- | --- |
| `DIDIT_API_KEY` | `x-api-key` for `POST /v3/session/` and `GET /v3/session/{id}/decision/` |
| `DIDIT_WEBHOOK_SECRET` | HMAC secret for `POST /api/webhooks/idv/didit` |
| `DIDIT_WORKFLOW_ID` | Tier 3, ID and selfie. Sandbox example: `89c8dc5a-2673-4603-973a-b7172aa33c33` |
| `DIDIT_DOC_WORKFLOW_ID` | Optional. Document-only workflow for the counter ID scan. No value is committed. Staging sets it on the host, for a sandbox workflow whose only step is ID verification. If unset, that method answers 409 and the desk shows the scan as unavailable. It does not use `DIDIT_WORKFLOW_ID` |
| `DIDIT_AML_WORKFLOW_ID` | Ignored in this slice. Tier 4 stays off even when this is set |
| `DIDIT_LIVE_ALLOWED` | Stays unset until the reseller agreement and the DPA are signed |

If the key, the webhook secret, or the tier 3 workflow id is missing, a Didit
start and the Didit webhook answer `503` `{ "error": "not_available" }`.

`DIDIT_API_BASE` is optional and is not set on Render. The public value must
be `https://verification.didit.me` with no userinfo and with port 443 or no
port. A loopback URL is accepted only off Render or on staging, so a local
stub can stand in. Off Render means `RENDER` is not exactly `true`. Any other
value is ignored.

## What a check does

In person and returning client do not call a provider. Tier 3 on a Didit shop
opens Didit's Basic KYC workflow (ID, liveness, face match) for ID and selfie
and for a full check at the counter. Tier 4 is
off. Setting `DIDIT_AML_WORKFLOW_ID` does not turn it on. A counter ID scan
opens `DIDIT_DOC_WORKFLOW_ID` only. A pass on that method needs the ID
feature Approved and a teller attestation recorded by the server (staff user
id, role, database time). FINTRAC expects the person to match the photo, so
the scan alone is not a verification. A failed, abandoned, or
declined scan is not billed, on every method. This slice does not settle a credit for a pass
either.

Every Approved webhook reads `GET /v3/session/{id}/decision/` before the body's Approved is trusted. A miss is not a pass. A document-only session does not need liveness or face match. Those steps are not in that workflow. The scan is ready only when that decision's `workflow_id` is `DIDIT_DOC_WORKFLOW_ID` and the ID list is present and Approved. An Approved decision with no ID list is recorded as "ID list not present" and does not pass. The teller's attestation is the face step. A negative answer does not pass. ID and selfie, and a full check at the counter, still need ID, liveness, and face match. An Approved that arrives a day or more after the check started is expired.

The client file reads the stored check. An Approved session whose record is not a pass does not read as Check passed.

`GET /api/idv/inquiries/:id/status` is that one check. The desk polls it. After five minutes an open Didit check is read from Didit again. After a day it is expired and leaves the shop's limit of five. `POST /api/idv/inquiries/:id/cancel` lets the teller cancel an open check. A second start reuses an open check only for the same method.

The counter scan is not refused for a missing province, and not for Quebec. Send-link and any check that uses Didit's face match still are. A new shop stores the owner's region as the branch province only on the staging runtime. Live provisioning does not. Migration 092 copies a stated province onto a branch that has none, and only when the database is the staging marker.

When `RESEND_API_KEY` or `EMAIL_FROM` is unset, send answers 503 `mail_not_configured`: "Email is not set up on this server. Use Copy link or Copy text." Staging leaves mail unset on purpose. Copy text is not an SMS.

The webhook accepts `status.updated` and `data.updated`. The signature is
HMAC-SHA256 over the raw body (`X-Signature`), or the canonical JSON form
(`X-Signature-V2`). The timestamp must be within 300 seconds. A repeat of the
same session id and status is one event. The decision body is not stored and
is not logged. The desk does not copy the ID photos or the selfie.

## Didit before live

`DIDIT_LIVE_ALLOWED` stays unset until the reseller agreement (Didit terms 6.3)
and the DPA are signed. These five items are still open:

1. Store the s.105 photo ID fields and reject expired documents, the same way Persona does.
2. The live gate (`DIDIT_LIVE_ALLOWED` stays unset).
3. Retention, deletion, and data location in the consent copy.
4. Declining the face match sends the client to the counter with no session.
5. Approved consent copy.

## Staging

1. Confirm the shop is a test shop (`is_test_shop`).
2. As the owner, set the identity provider to Didit and turn checks on.
   On the desk this is Settings, Clients, Identity provider, and only when
   the shop is allowed to choose Didit.
3. Point Didit's sandbox webhook at
   `https://currencydesk-staging.onrender.com/api/webhooks/idv/didit`
   for `status.updated` and `data.updated`, version v3.
4. Start an ID and selfie check. The counter shows a `verify.didit.me` link.
   The link step says "The link goes to the customer's email, or they get a
   copied message or the Copy link." The same screen shows "What the customer does": "The link goes to the
   customer by email, or you copy a text. The counter device is never handed
   over." "The customer reads
   the notice and chooses whether to go ahead. If they say no, check the ID
   at the counter." "The customer scans their ID and takes a selfie with
   Didit." "The result comes back to this screen." Under that list: "Your
   shop is not billed for a check that is declined, abandoned or expired."
   A Persona shop does not show them. The email subject is "Your ID check
   link from" the shop legal name. The message says that shop sent the link
   to complete the ID check, then the link, then to ignore it or contact
   that shop at its privacy contact. A missing privacy contact is refused.

`GET /api/idv/clients/:clientId` also returns `provider`, `ready`
(`off`, `not_test_shop`, `not_configured`, `privacy_missing`, `ok`),
`checksEnabled`, `testShop`, and `sandbox` to any signed-in desk role. The
consent read returns the same `ready`, `testShop`, and `sandbox`. A stopped
check on the desk says why. Checks off say "Automatic ID checks are off.
Check the ID in person instead." A ready Persona shop says "Automatic ID
check uses Persona." and adds " (test)" when `sandbox` is true. Didit is
sandbox only, so a ready Didit shop says "Automatic ID check uses Didit
(test)." Not configured and not a test shop say the automatic check is not
available and to check the ID in person. The teller screen does not say
staging. A missing privacy contact says the owner adds it in Settings,
Clients and KYC. Customer consent uses "the staff at this counter"
when the privacy contact is empty, and drops the privacy-policy sentence when
there is no URL. Staging still blocks the customer link until the privacy
fields are set. That fallback wording is draft for Compliance review (CD-219).

## References

- https://docs.didit.me/sessions-api/create-session
- https://docs.didit.me/sessions-api/retrieve-session
- https://docs.didit.me/integration/webhooks
- https://docs.didit.me/integration/verification-statuses
