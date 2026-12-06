import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { streamAiSdk, completeAiSdkText } = vi.hoisted(() => ({
  streamAiSdk: vi.fn(),
  completeAiSdkText: vi.fn(),
}));

vi.mock("./aiSdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./aiSdk")>()),
  streamAiSdk,
  completeAiSdkText,
}));

import { completeWithProvider, streamWithProvider } from "./providers";
import { pseudonymizesFor } from "./pseudonymize";
import type { NormalizedToolCall, StreamChatParams } from "./types";

// Synthetic identifiers: a textbook PESEL and a NIP with a valid check digit.
const PESEL = "44051401359";
const NIP = "5260250995";

const sent = (index = 0) => streamAiSdk.mock.calls[index][0] as StreamChatParams;
const everythingSent = (params: StreamChatParams) => JSON.stringify(params, (_key, value) =>
  typeof value === "function" ? undefined : value,
);

beforeEach(() => {
  streamAiSdk.mockReset();
  completeAiSdkText.mockReset();
  vi.stubEnv("PSEUDONYMIZE_IDENTIFIERS", "true");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const params = (overrides: Partial<StreamChatParams> = {}): StreamChatParams => ({
  model: "claude-opus-5-5",
  systemPrompt: `The client's NIP is ${NIP}.`,
  messages: [
    { role: "user", content: `Draft a letter for PESEL ${PESEL}.` },
    { role: "assistant", content: "Which court?", reasoning: `Thinking about ${PESEL}` },
    { role: "user", content: "Warsaw." },
  ],
  apiKeys: { claude: "user-key" },
  ...overrides,
});

describe("pseudonymizesFor", () => {
  it("applies to cloud models when the deployment or the workspace asks", () => {
    expect(pseudonymizesFor("claude-opus-5-5", {})).toBe(true);
    vi.stubEnv("PSEUDONYMIZE_IDENTIFIERS", "");
    expect(pseudonymizesFor("claude-opus-5-5", {})).toBe(false);
    expect(pseudonymizesFor("claude-opus-5-5", { pseudonymize: true })).toBe(true);
  });

  it("leaves local models alone: nothing sent to them leaves the firm", () => {
    expect(pseudonymizesFor("ollama:bielik", { pseudonymize: true })).toBe(false);
  });
});

describe("streamWithProvider with pseudonymization", () => {
  it("sends tokens to the provider and gives the caller real values", async () => {
    const deltas: string[] = [];
    const reasoning: string[] = [];
    streamAiSdk.mockImplementation(async (request: StreamChatParams) => {
      request.callbacks?.onReasoningDelta?.("Using [PES");
      request.callbacks?.onReasoningDelta?.("EL_1]");
      request.callbacks?.onReasoningBlockEnd?.();
      for (const chunk of ["Letter for [PESEL_", "1] (client [NIP", "_1])."]) {
        request.callbacks?.onContentDelta?.(chunk);
      }
      return { fullText: "Letter for [PESEL_1] (client [NIP_1])." };
    });

    const result = await streamWithProvider(params({
      callbacks: {
        onContentDelta: (text) => deltas.push(text),
        onReasoningDelta: (text) => reasoning.push(text),
      },
    }));

    const request = everythingSent(sent());
    expect(request).not.toContain(PESEL);
    expect(request).not.toContain(NIP);
    expect(sent().systemPrompt).toBe("The client's NIP is [NIP_1].");
    expect(sent().messages[0].content).toBe("Draft a letter for PESEL [PESEL_1].");
    expect(sent().messages[1].reasoning).toBe("Thinking about [PESEL_1]");
    expect(sent().messages[2]).not.toHaveProperty("reasoning");

    expect(result.fullText).toBe(`Letter for ${PESEL} (client ${NIP}).`);
    expect(deltas.join("")).toBe(result.fullText);
    expect(reasoning.join("")).toBe(`Using ${PESEL}`);
  });

  it("runs tools with real values and returns their results as tokens", async () => {
    const runTools = vi.fn(async (_calls: NormalizedToolCall[]) => [
      { tool_use_id: "t1", content: `Found: NIP ${NIP}, PESEL ${PESEL}` },
    ]);
    const started = vi.fn();
    let toolResult = "";
    streamAiSdk.mockImplementation(async (request: StreamChatParams) => {
      const call = { id: "t1", name: "find_in_document", input: { query: "[PESEL_1]" } };
      request.callbacks?.onToolCallStart?.(call);
      const [result] = await request.runTools!([call]);
      toolResult = result.content;
      const search = { id: "t2", name: "web_search", input: { query: "[PESEL_1]" } };
      await request.runTools!([search]);
      const judgments = { id: "t3", name: "pl_law_search_judgments", input: { query: "[PESEL_1]" } };
      await request.runTools!([judgments]);
      const register = { id: "t4", name: "pl_registry_vat_whitelist", input: { nip: "[NIP_1]" } };
      await request.runTools!([register]);
      return { fullText: "" };
    });

    await streamWithProvider(params({ runTools, callbacks: { onToolCallStart: started } }));

    expect(started).toHaveBeenCalledWith(expect.objectContaining({ input: { query: PESEL } }));
    expect(runTools.mock.calls[0][0]).toEqual([
      { id: "t1", name: "find_in_document", input: { query: PESEL } },
    ]);
    // Public services (web search, the Polish legal sources) never get the real identifier.
    expect(runTools.mock.calls[1][0]).toEqual([
      { id: "t2", name: "web_search", input: { query: "[PESEL_1]" } },
    ]);
    expect(runTools.mock.calls[2][0]).toEqual([
      { id: "t3", name: "pl_law_search_judgments", input: { query: "[PESEL_1]" } },
    ]);
    // A register lookup needs the number itself and sends it only to the register that holds it.
    expect(runTools.mock.calls[3][0]).toEqual([
      { id: "t4", name: "pl_registry_vat_whitelist", input: { nip: NIP } },
    ]);
    expect(toolResult).toBe("Found: NIP [NIP_1], PESEL [PESEL_1]");
  });

  it("keeps a source prefix cacheable when it pseudonymizes to a prefix", async () => {
    streamAiSdk.mockResolvedValue({ fullText: "" });
    const source = `Contract with NIP ${NIP}.\n`;
    await streamWithProvider(params({
      systemPrompt: "Extract.",
      messages: [{ role: "user", content: `${source}Question about PESEL ${PESEL}?` }],
      sourcePrefixLength: source.length,
    }));
    const message = sent().messages[0].content;
    expect(message).toBe("Contract with NIP [NIP_1].\nQuestion about PESEL [PESEL_1]?");
    expect(message.slice(0, sent().sourcePrefixLength)).toBe("Contract with NIP [NIP_1].\n");
  });

  it("drops the prefix hint when an identifier straddles it", async () => {
    streamAiSdk.mockResolvedValue({ fullText: "" });
    await streamWithProvider(params({
      messages: [{ role: "user", content: `PESEL ${PESEL} here` }],
      sourcePrefixLength: "PESEL 4405".length,
    }));
    expect(sent().messages[0].content).toBe("PESEL [PESEL_1] here");
    expect(sent().sourcePrefixLength).toBeUndefined();
  });

  it("restores the answer a follow-up check reads", async () => {
    const followUp = vi.fn(() => null);
    streamAiSdk.mockImplementation(async (request: StreamChatParams) => {
      request.followUp?.("Done for [PESEL_1].");
      return { fullText: "Done for [PESEL_1]." };
    });
    await streamWithProvider(params({ followUp }));
    expect(followUp).toHaveBeenCalledWith(`Done for ${PESEL}.`);
  });

  it("sends real values to local models", async () => {
    streamAiSdk.mockResolvedValue({ fullText: "" });
    await streamWithProvider(params({ model: "ollama:bielik", apiKeys: { pseudonymize: true } }));
    expect(sent().messages[0].content).toContain(PESEL);
  });
});

describe("completeWithProvider with pseudonymization", () => {
  it("pseudonymizes the prompt and restores the answer", async () => {
    completeAiSdkText.mockResolvedValue("Title: [PESEL_1]");
    const answer = await completeWithProvider({
      model: "claude-opus-5-5",
      systemPrompt: `About ${NIP}`,
      user: `Summarize PESEL ${PESEL}`,
      apiKeys: { claude: "user-key" },
    });
    const [request] = completeAiSdkText.mock.calls[0];
    expect(request.systemPrompt).toBe("About [NIP_1]");
    expect(request.user).toBe("Summarize PESEL [PESEL_1]");
    expect(answer).toBe(`Title: ${PESEL}`);
  });
});
