import { beforeEach, describe, expect, it, vi } from "vitest";

const { streamChatWithTools, runToolCalls, searchWeb } = vi.hoisted(() => ({
  streamChatWithTools: vi.fn(async (_params: StreamChatCall) => ({
    fullText: "",
  })),
  runToolCalls: vi.fn(async (_calls: { function: { name: string } }[]) => ({
    toolResults: [] as { tool_call_id: string; content: string }[],
    docsRead: [],
    docsFound: [],
    docsCreated: [],
    docsReplicated: [],
    workflowsApplied: [],
    docsEdited: [],
    askInputsEvents: [],
    courtlistenerEvents: [],
    caseCitationEvents: [],
    mcpEvents: [],
  })),
  searchWeb: vi.fn(),
}));

vi.mock("../../../../lib/llm", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("../../../../lib/llm/models")),
  streamChatWithTools: (params: StreamChatCall) => streamChatWithTools(params),
}));

const buildUserMcpTools = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../../../../lib/mcpConnectors", () => ({ buildUserMcpTools }));

vi.mock("../tools/toolDispatcher", () => ({
  runToolCalls: (calls: { function: { name: string } }[]) =>
    runToolCalls(calls),
}));

vi.mock("../../../../lib/webSearch", async () => ({
  ...(await vi.importActual<Record<string, unknown>>("../../../../lib/webSearch")),
  searchWeb,
}));

import { runLLMStream } from "../streaming";

type StreamChatCall = {
  tools: { function: { name: string } }[];
  runTools?: (
    calls: { id: string; name: string; input: Record<string, unknown> }[],
  ) => Promise<{ tool_use_id: string; content: string }[]>;
  [key: string]: unknown;
};


function baseParams() {
  return {
    model: "ollama/bielik",
    apiMessages: [{ role: "user", content: "Privileged facts of the matter" }],
    docStore: new Map(),
    docIndex: {},
    userId: "u1",
    db: {} as never,
    write: vi.fn(),
    nonce: "turnnonce",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  streamChatWithTools.mockResolvedValue({ fullText: "" });
});

const toolNames = () =>
  streamChatWithTools.mock.calls[0]![0].tools.map((t) => t.function.name);

describe("runLLMStream in a workspace that keeps its work local", () => {
  it("offers no web search, case-law research or connector, whatever the caller asked for", async () => {
    await runLLMStream({
      ...baseParams(),
      webSearch: "brave",
      includeResearchTools: true,
      apiKeys: { brave: "brave-key", localOnly: true },
    });

    const names = toolNames();
    expect(names).not.toContain("web_search");
    expect(names).not.toContain("read_webpage");
    expect(names.some((name) => name.startsWith("courtlistener_"))).toBe(false);
    expect(names).toContain("read_document");
    expect(buildUserMcpTools).not.toHaveBeenCalled();
  });

  it("does not dispatch a case-law call the model names from memory", async () => {
    streamChatWithTools.mockImplementationOnce(async (params) => {
      await params.runTools?.([
        { id: "c1", name: "courtlistener_search_case_law", input: { query: "x" } },
        { id: "d1", name: "read_document", input: { doc_id: "doc-0" } },
      ]);
      return { fullText: "" };
    });

    await runLLMStream({ ...baseParams(), apiKeys: { localOnly: true } });

    expect(runToolCalls.mock.calls[0]![0].map((c) => c.function.name)).toEqual([
      "read_document",
    ]);
  });

  it("offers no Polish legal sources either", async () => {
    vi.stubEnv("POLISH_LEGAL_SOURCES", "true");
    try {
      await runLLMStream({ ...baseParams(), apiKeys: { localOnly: true } });
      expect(toolNames().some((name) => name.startsWith("pl_law_"))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("offers no Polish registers either", async () => {
    vi.stubEnv("POLISH_REGISTRIES", "true");
    try {
      await runLLMStream({ ...baseParams(), apiKeys: { localOnly: true } });
      expect(toolNames().some((name) => name.startsWith("pl_registry_"))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("still offers them in a standard workspace", async () => {
    await runLLMStream({ ...baseParams(), model: "gemini-3.8-flash", webSearch: "brave", apiKeys: { brave: "k" } });
    expect(toolNames()).toContain("web_search");
    expect(buildUserMcpTools).toHaveBeenCalled();
  });
});

describe("runLLMStream with the Polish legal sources", () => {
  const params = () => ({ ...baseParams(), model: "gemini-3.8-flash", apiKeys: {} });

  it("offers them, with their instructions, when the deployment turns them on", async () => {
    vi.stubEnv("POLISH_LEGAL_SOURCES", "true");
    try {
      await runLLMStream(params());
      expect(toolNames()).toEqual(expect.arrayContaining(["pl_law_search_acts", "pl_law_read_judgment"]));
      expect(streamChatWithTools.mock.calls[0]![0].systemPrompt).toContain("POLISH LAW RESEARCH");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("neither offers nor runs them otherwise", async () => {
    streamChatWithTools.mockImplementationOnce(async (call) => {
      await call.runTools?.([
        { id: "p1", name: "pl_law_search_acts", input: { title: "kodeks" } },
        { id: "d1", name: "read_document", input: { doc_id: "doc-0" } },
      ]);
      return { fullText: "" };
    });
    await runLLMStream(params());
    expect(toolNames().some((name) => name.startsWith("pl_law_"))).toBe(false);
    expect(streamChatWithTools.mock.calls[0]![0].systemPrompt).not.toContain("POLISH LAW RESEARCH");
    expect(runToolCalls.mock.calls[0]![0].map((c) => c.function.name)).toEqual(["read_document"]);
  });

  it("leaves them out of surfaces that ask for none", async () => {
    vi.stubEnv("POLISH_LEGAL_SOURCES", "true");
    try {
      await runLLMStream({ ...params(), includePolishLawTools: false });
      expect(toolNames().some((name) => name.startsWith("pl_law_"))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("runLLMStream with the Polish registers", () => {
  const params = () => ({ ...baseParams(), model: "gemini-3.8-flash", apiKeys: {} });

  it("offers them, with their instructions, when the deployment turns them on", async () => {
    vi.stubEnv("POLISH_REGISTRIES", "true");
    try {
      await runLLMStream(params());
      expect(toolNames()).toEqual(expect.arrayContaining(["pl_registry_krs", "pl_registry_vat_whitelist"]));
      expect(toolNames().some((name) => name.startsWith("pl_law_"))).toBe(false);
      expect(streamChatWithTools.mock.calls[0]![0].systemPrompt).toContain("POLISH PUBLIC REGISTERS");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("neither offers nor runs them otherwise", async () => {
    vi.stubEnv("POLISH_LEGAL_SOURCES", "true");
    streamChatWithTools.mockImplementationOnce(async (call) => {
      await call.runTools?.([
        { id: "r1", name: "pl_registry_krs", input: { krs: "0000019193" } },
        { id: "d1", name: "read_document", input: { doc_id: "doc-0" } },
      ]);
      return { fullText: "" };
    });
    try {
      await runLLMStream(params());
      expect(toolNames().some((name) => name.startsWith("pl_registry_"))).toBe(false);
      expect(streamChatWithTools.mock.calls[0]![0].systemPrompt).not.toContain("POLISH PUBLIC REGISTERS");
      expect(runToolCalls.mock.calls[0]![0].map((c) => c.function.name)).toEqual(["read_document"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("leaves them out of surfaces that ask for none", async () => {
    vi.stubEnv("POLISH_REGISTRIES", "true");
    try {
      await runLLMStream({ ...params(), includePolishRegistryTools: false });
      expect(toolNames().some((name) => name.startsWith("pl_registry_"))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
