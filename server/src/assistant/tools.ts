/* CD-326. The desk reads the assistant may make.

   Each one is a read the person asking could already make on their own
   screen, through the same service and as the same person. That is what
   keeps a teller's question from seeing a manager's numbers: the service
   checks the role and withholds what the role may not see, exactly as it
   does for the screen.

   Only figures for now. Reads that carry client names and details
   (customer lookup, structuring watch, filed reports) are left out until
   the owner decides whether client details may go to the model provider. */

import type { LedgerActor } from "../ledger/service.js";
import type { AssistantTool } from "./loop.js";

export interface DeskReads {
  /* Returns null when the window is not a valid one. */
  summaryWindow(input: Record<string, unknown>): { from?: string; to?: string } | null;
  summary(actor: LedgerActor, window: { from?: string; to?: string }): Promise<unknown>;
  position(actor: LedgerActor): Promise<unknown>;
  tillBalances(actor: LedgerActor): Promise<unknown>;
  vault(actor: LedgerActor): Promise<unknown>;
  /* The IANA zone the desk keeps its business days in. */
  zone(actor: LedgerActor): Promise<string | null>;
}

const none = { type: "object", properties: {}, additionalProperties: false };

export function deskTools(actor: LedgerActor, reads: DeskReads): AssistantTool[] {
  return [
    {
      name: "desk_summary",
      description:
        "Deals, volume and the desk's figures for this till over a time window. Earnings are only present when this person's role may see them. Times are ISO 8601 with an offset. Leave both out for everything this till has posted.",
      input_schema: {
        type: "object",
        properties: {
          from: { type: "string", description: "Start of the window, ISO 8601 with offset" },
          to: { type: "string", description: "End of the window, ISO 8601 with offset" },
        },
        additionalProperties: false,
      },
      async run(input) {
        const window = reads.summaryWindow(input);
        if (!window) return { error: "That window is not valid. Times need an offset, and the start must come before the end." };
        return reads.summary(actor, window);
      },
    },
    {
      name: "desk_position",
      description: "How much of each currency the desk holds now, with cost figures where this person's role may see them.",
      input_schema: none,
      run: () => reads.position(actor),
    },
    {
      name: "till_balances",
      description: "The cash in this person's till by currency. Amounts are withheld when someone else holds the till.",
      input_schema: none,
      run: () => reads.tillBalances(actor),
    },
    {
      name: "vault_position",
      description: "The vault's cash by currency for the branches this person may see.",
      input_schema: none,
      run: () => reads.vault(actor),
    },
  ];
}
