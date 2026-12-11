/* CD-326. The desk assistant's loop and model client, without a database.
   The model is a fake here: no key, no network. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { assistantModelFromEnv, AssistantModelError, type AssistantModel, type AssistantModelReply } from "../src/assistant/client.js";
import { MAX_TOOL_CALLS, MAX_TOOL_RESULT_CHARS, runAssistant, type AssistantTool } from "../src/assistant/loop.js";
import { deskTools, type DeskReads } from "../src/assistant/tools.js";

const usage = { inputTokens: 10, outputTokens: 5 };
const scripted = (...replies: AssistantModelReply[]) => {
  const sent: unknown[] = [];
  const model: AssistantModel = {
    model: "test-model",
    async send(request) {
      sent.push(JSON.parse(JSON.stringify(request)));
      const next = replies.shift();
      if (!next) throw new Error("no scripted reply left");
      return next;
    },
  };
  return { model, sent };
};
const ask = (id: string, name: string, input: Record<string, unknown> = {}): AssistantModelReply => ({
  content: [{ type: "tool_use", id, name, input }],
  stopReason: "tool_use",
  usage,
});
const say = (text: string): AssistantModelReply => ({ content: [{ type: "text", text }], stopReason: "end_turn", usage });
const tool = (name: string, run: AssistantTool["run"]): AssistantTool => ({
  name, description: name, input_schema: { type: "object", properties: {} }, run,
});

describe("assistant model settings", () => {
  it("is off without a key or without a chosen model", () => {
    expect(assistantModelFromEnv({})).toBeNull();
    expect(assistantModelFromEnv({ ANTHROPIC_API_KEY: "k" })).toBeNull();
    expect(assistantModelFromEnv({ ASSISTANT_MODEL: "m" })).toBeNull();
    expect(assistantModelFromEnv({ ANTHROPIC_API_KEY: "  ", ASSISTANT_MODEL: "m" })).toBeNull();
    expect(assistantModelFromEnv({ ANTHROPIC_API_KEY: "k", ASSISTANT_MODEL: "m" })?.model).toBe("m");
  });
});

describe("assistant model client", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the key in a header, never in the body, and reads the reply", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 3, output_tokens: 2 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const model = assistantModelFromEnv({ ANTHROPIC_API_KEY: "secret-key", ASSISTANT_MODEL: "chosen-model" })!;
    const reply = await model.send({ system: "s", messages: [{ role: "user", content: "hi" }], tools: [], maxTokens: 50 });
    expect(reply).toEqual({ content: [{ type: "text", text: "ok" }], stopReason: "end_turn", usage: { inputTokens: 3, outputTokens: 2 } });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>)["x-api-key"]).toBe("secret-key");
    expect(String(init.body)).not.toContain("secret-key");
    expect(JSON.parse(String(init.body))).toMatchObject({ model: "chosen-model", max_tokens: 50 });
  });

  it("turns a refusal into a model error that carries the status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("overloaded", { status: 529 })));
    const model = assistantModelFromEnv({ ANTHROPIC_API_KEY: "k", ASSISTANT_MODEL: "m" })!;
    await expect(model.send({ system: "s", messages: [], tools: [], maxTokens: 1 })).rejects.toMatchObject({
      name: "AssistantModelError", status: 529,
    });
  });

  it("turns a network failure into a model error with no status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    const model = assistantModelFromEnv({ ANTHROPIC_API_KEY: "k", ASSISTANT_MODEL: "m" })!;
    const failure = await model.send({ system: "s", messages: [], tools: [], maxTokens: 1 }).catch((error) => error);
    expect(failure).toBeInstanceOf(AssistantModelError);
    expect(failure.status).toBeNull();
  });
});

describe("one question", () => {
  it("answers straight away when no read is needed", async () => {
    const { model, sent } = scripted(say("Hello."));
    const result = await runAssistant(model, [], [{ role: "user", content: "hi" }]);
    expect(result).toEqual({ answer: "Hello.", toolsUsed: [], usage, outcome: "answered" });
    expect((sent[0] as { system: string }).system).toContain("Do not add, subtract, convert or round money");
  });

  it("runs the reads the model asks for and hands back what they returned", async () => {
    const position = vi.fn(async () => ({ USD: "1200.00" }));
    const { model, sent } = scripted(ask("t1", "desk_position"), say("You hold 1200.00 USD."));
    const result = await runAssistant(model, [tool("desk_position", position)], [{ role: "user", content: "usd?" }]);
    expect(position).toHaveBeenCalledOnce();
    expect(result.answer).toBe("You hold 1200.00 USD.");
    expect(result.toolsUsed).toEqual(["desk_position"]);
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 10 });
    const second = sent[1] as { messages: Array<{ role: string; content: unknown }> };
    expect(second.messages.at(-1)).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content: JSON.stringify({ USD: "1200.00" }) }],
    });
  });

  it("passes a refusal from the book on as a code, and nothing else of the error", async () => {
    const refused = Object.assign(new Error("internal detail"), { code: "AUTHORIZATION_DENIED" });
    const broken = new Error("connection string postgres://secret");
    const { model, sent } = scripted(
      { content: [{ type: "tool_use", id: "a", name: "vault_position", input: {} }, { type: "tool_use", id: "b", name: "till_balances", input: {} }], stopReason: "tool_use", usage },
      say("You can't see the vault."),
    );
    await runAssistant(model, [
      tool("vault_position", async () => { throw refused; }),
      tool("till_balances", async () => { throw broken; }),
    ], [{ role: "user", content: "vault?" }]);
    const results = JSON.stringify((sent[1] as { messages: unknown[] }).messages.at(-1));
    expect(results).toContain("AUTHORIZATION_DENIED");
    expect(results).not.toContain("internal detail");
    expect(results).not.toContain("postgres://");
    expect(results).toContain("unavailable");
  });

  it("adds the desk's context to the system text", async () => {
    const { model, sent } = scripted(say("ok"));
    await runAssistant(model, [], [{ role: "user", content: "today?" }], "The time now is 2026-12-11T22:00:00.000Z (UTC).");
    expect((sent[0] as { system: string }).system).toContain("The time now is 2026-12-11T22:00:00.000Z (UTC).");
  });

  it("refuses a read that does not exist", async () => {
    const { model, sent } = scripted(ask("x", "post_deal"), say("I can only read."));
    await runAssistant(model, [], [{ role: "user", content: "post it" }]);
    expect(JSON.stringify((sent[1] as { messages: unknown[] }).messages.at(-1))).toContain("No such desk read");
  });

  it("stops a question that keeps asking for reads past the cap", async () => {
    const replies = Array.from({ length: MAX_TOOL_CALLS + 2 }, (_, i) => ask(`t${i}`, "desk_position"));
    const { model } = scripted(...replies);
    const position = vi.fn(async () => ({}));
    const result = await runAssistant(model, [tool("desk_position", position)], [{ role: "user", content: "loop" }]);
    expect(result.outcome).toBe("tool_limit");
    expect(position).toHaveBeenCalledTimes(MAX_TOOL_CALLS);
    expect(result.answer.length).toBeGreaterThan(0);
  });

  it("cuts a long result and says it was cut", async () => {
    const { model, sent } = scripted(ask("t", "desk_summary"), say("done"));
    await runAssistant(model, [tool("desk_summary", async () => ({ rows: "x".repeat(MAX_TOOL_RESULT_CHARS * 2) }))], [{ role: "user", content: "all" }]);
    const content = ((sent[1] as { messages: Array<{ content: Array<{ content: string }> }> }).messages.at(-1)!.content[0]!).content;
    expect(content.length).toBeLessThan(MAX_TOOL_RESULT_CHARS + 200);
    expect(content).toContain("[cut:");
  });
});

describe("desk reads", () => {
  const actor = { userId: "u", tenantId: "t", legalEntityId: "l", branchId: "b", workspaceId: "w", tillId: "till", role: "supervisor", authorizedBranchIds: [] };
  const reads: DeskReads = {
    summaryWindow: (input) => (typeof input.from === "string" && input.from.startsWith("bad") ? null : (input as { from?: string; to?: string })),
    summary: vi.fn(async () => ({ deals: 3 })),
    position: vi.fn(async () => ({})),
    tillBalances: vi.fn(async () => ({})),
    vault: vi.fn(async () => ({})),
    zone: vi.fn(async () => "America/Toronto"),
  };

  it("reads as the person asking", async () => {
    const tools = deskTools(actor, reads);
    expect(tools.map((t) => t.name)).toEqual(["desk_summary", "desk_position", "till_balances", "vault_position"]);
    for (const t of tools) await t.run({});
    expect(reads.summary).toHaveBeenCalledWith(actor, {});
    expect(reads.position).toHaveBeenCalledWith(actor);
    expect(reads.tillBalances).toHaveBeenCalledWith(actor);
    expect(reads.vault).toHaveBeenCalledWith(actor);
  });

  it("does not run a summary on a window that is not valid", async () => {
    const summary = deskTools(actor, reads)[0]!;
    (reads.summary as ReturnType<typeof vi.fn>).mockClear();
    expect(await summary.run({ from: "bad" })).toMatchObject({ error: expect.any(String) });
    expect(reads.summary).not.toHaveBeenCalled();
  });

  it("offers no read that carries client details", () => {
    const names = deskTools(actor, reads).map((t) => t.name).join(" ");
    expect(names).not.toMatch(/customer|client|structuring|filing/);
  });
});
