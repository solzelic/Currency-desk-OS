/* CD-326. One question to the desk assistant, start to finish.

   The model may ask for desk figures through the tools below. Each tool
   is a read the person asking could already make on their own screen,
   run as that person, so a teller's question never sees what a teller's
   screen would not. The model does not do money arithmetic: it reads the
   figures the book already computed and says when one is missing.

   Bounded on purpose. At most MAX_TOOL_CALLS reads per question and a
   fixed answer length, so one question has a known worst case. */

import type { AssistantBlock, AssistantModel, AssistantToolSpec, AssistantToolUse, AssistantTurn } from "./client.js";

export const MAX_TOOL_CALLS = 6;
export const MAX_ANSWER_TOKENS = 1024;
/* A tool result is the desk's own JSON. Long books are cut, and the cut
   is said out loud so the model does not treat a partial list as whole. */
export const MAX_TOOL_RESULT_CHARS = 16_000;

export type AssistantTool = AssistantToolSpec & {
  run(input: Record<string, unknown>): Promise<unknown>;
};

export type AssistantOutcome = {
  answer: string;
  toolsUsed: string[];
  usage: { inputTokens: number; outputTokens: number };
  /* "answered", or "tool_limit" when the model kept asking for reads
     past the cap and was stopped. */
  outcome: "answered" | "tool_limit";
};

export const ASSISTANT_SYSTEM = [
  "You are the desk assistant inside Currency Desk OS, used by staff at a currency exchange shop.",
  "Answer questions about this desk using the tools. Every figure you give must come from a tool result in this conversation.",
  "Do not add, subtract, convert or round money yourself. Quote amounts as the tool returned them, with their currency.",
  "If a figure is missing, withheld, or not available to this person, say so plainly. Never guess a figure.",
  "You can read, not act. You cannot post deals, move cash, change rates or file reports. If asked to, say which screen does it.",
  "You do not give legal or compliance rulings. For reporting duties, point to the desk's compliance screens and the compliance officer.",
  "Keep answers short, in plain words, for someone at a counter.",
].join(" ");

const clip = (text: string): string =>
  text.length <= MAX_TOOL_RESULT_CHARS
    ? text
    : `${text.slice(0, MAX_TOOL_RESULT_CHARS)}\n[cut: the result was longer than the assistant reads; say the list may be incomplete]`;

export async function runAssistant(
  model: AssistantModel,
  tools: AssistantTool[],
  conversation: AssistantTurn[],
  /* Facts the model needs to read the book the right way round, such as
     the time now and the desk's own time zone for "today". */
  context = "",
): Promise<AssistantOutcome> {
  const system = context ? `${ASSISTANT_SYSTEM}\n\n${context}` : ASSISTANT_SYSTEM;
  const specs: AssistantToolSpec[] = tools.map(({ name, description, input_schema }) => ({ name, description, input_schema }));
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const messages: AssistantTurn[] = [...conversation];
  const toolsUsed: string[] = [];
  const usage = { inputTokens: 0, outputTokens: 0 };

  for (let round = 0; ; round += 1) {
    const reply = await model.send({ system, messages, tools: specs, maxTokens: MAX_ANSWER_TOKENS });
    usage.inputTokens += reply.usage.inputTokens;
    usage.outputTokens += reply.usage.outputTokens;
    const asks = reply.content.filter((block): block is AssistantToolUse => block.type === "tool_use");
    const text = reply.content
      .filter((block): block is { type: "text"; text: string } => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .trim();

    if (reply.stopReason !== "tool_use" || asks.length === 0) {
      return { answer: text, toolsUsed, usage, outcome: "answered" };
    }
    if (toolsUsed.length + asks.length > MAX_TOOL_CALLS) {
      return {
        answer: text || "That question needs more of the book than I read in one go. Try asking about one part of it.",
        toolsUsed,
        usage,
        outcome: "tool_limit",
      };
    }

    const results: AssistantBlock[] = [];
    for (const ask of asks) {
      toolsUsed.push(ask.name);
      const tool = byName.get(ask.name);
      if (!tool) {
        results.push({ type: "tool_result", tool_use_id: ask.id, content: "No such desk read.", is_error: true });
        continue;
      }
      try {
        const value = await tool.run(ask.input ?? {});
        results.push({ type: "tool_result", tool_use_id: ask.id, content: clip(JSON.stringify(value)) });
      } catch (error) {
        /* A refusal from the book (no permission, no till open) is an
           answer the model should pass on, not a crash. The code is safe
           to show; anything else is said as unavailable. */
        const code = (error as { code?: unknown }).code;
        results.push({
          type: "tool_result",
          tool_use_id: ask.id,
          content: typeof code === "string" ? `The desk refused this read: ${code}` : "This read is unavailable right now.",
          is_error: true,
        });
      }
    }
    messages.push({ role: "assistant", content: reply.content });
    messages.push({ role: "user", content: results });
    if (round > MAX_TOOL_CALLS) {
      return { answer: text, toolsUsed, usage, outcome: "tool_limit" };
    }
  }
}
