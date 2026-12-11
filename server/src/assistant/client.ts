/* CD-326. The desk assistant's model, called from the server.

   The browser used to call a model straight from the page, which only
   works inside a design preview. On a real desk there is no model in the
   page, and there should not be: the key would be in every browser and
   every question would carry the desk's figures with it. So the model is
   called here, with a key only the server holds.

   Plain fetch, the same way growth/research.ts calls Tavily, rather than
   a new SDK dependency for one endpoint.

   Two settings, both on the server:
     ANTHROPIC_API_KEY  the key. Missing means the assistant is off.
     ASSISTANT_MODEL    which model. No default in code, so a desk never
                        runs on a model nobody chose. Missing means off.
   Neither is read by the browser, and the server boots without them. */

export type AssistantText = { type: "text"; text: string };
export type AssistantToolUse = { type: "tool_use"; id: string; name: string; input: Record<string, unknown> };
export type AssistantToolResult = { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
export type AssistantBlock = AssistantText | AssistantToolUse | AssistantToolResult;
export type AssistantTurn = { role: "user" | "assistant"; content: string | AssistantBlock[] };
export type AssistantToolSpec = { name: string; description: string; input_schema: Record<string, unknown> };

export type AssistantModelReply = {
  content: AssistantBlock[];
  stopReason: string | null;
  usage: { inputTokens: number; outputTokens: number };
};

export interface AssistantModel {
  readonly model: string;
  send(request: { system: string; messages: AssistantTurn[]; tools: AssistantToolSpec[]; maxTokens: number }): Promise<AssistantModelReply>;
}

/* What the desk is told when the model side fails. The provider's own
   error text can carry request ids and account detail, so it stays in
   the server log and never reaches the screen. */
export class AssistantModelError extends Error {
  constructor(readonly status: number | null, message: string) {
    super(message);
    this.name = "AssistantModelError";
  }
}

const ENDPOINT = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";

export function assistantModelFromEnv(env: NodeJS.ProcessEnv = process.env): AssistantModel | null {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const model = env.ASSISTANT_MODEL?.trim();
  if (!apiKey || !model) return null;
  return {
    model,
    async send({ system, messages, tools, maxTokens }) {
      let response: Response;
      try {
        response = await fetch(ENDPOINT, {
          method: "POST",
          headers: {
            "x-api-key": apiKey,
            "anthropic-version": API_VERSION,
            "content-type": "application/json",
          },
          body: JSON.stringify({ model, max_tokens: maxTokens, system, messages, tools }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
        throw new AssistantModelError(null, `assistant model unreachable: ${(error as Error).name}`);
      }
      if (!response.ok) {
        /* Read the body for the log, never for the reply. */
        const detail = (await response.text().catch(() => "")).slice(0, 400);
        throw new AssistantModelError(response.status, `assistant model refused (${response.status}): ${detail}`);
      }
      const body = await response.json() as {
        content?: AssistantBlock[];
        stop_reason?: string | null;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      return {
        content: Array.isArray(body.content) ? body.content : [],
        stopReason: body.stop_reason ?? null,
        usage: { inputTokens: body.usage?.input_tokens ?? 0, outputTokens: body.usage?.output_tokens ?? 0 },
      };
    },
  };
}
