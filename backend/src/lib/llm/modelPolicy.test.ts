import { afterEach, describe, expect, it, vi } from "vitest";
import {
    ENDPOINT_NOT_ALLOWED_MESSAGE,
    LOCAL_ONLY_MESSAGE,
    PROVIDER_NOT_ALLOWED_MESSAGE,
    REGION_NOT_ALLOWED_MESSAGE,
    assertModelAllowed,
    modelDestination,
    modelPolicyDenial,
} from "./modelPolicy";
import { completeWithProvider, streamWithProvider } from "./providers";
import { ProviderConfigurationError } from "./providerErrors";
import type { UserApiKeys } from "./types";

afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

const bedrockIn = (region: string): UserApiKeys => ({
    bedrock: "bedrock-key",
    providerSettings: { bedrock: { region } },
});

const FAKE_PRIVATE_KEY = `-----BEGIN ${"PRIVATE"} KEY-----\\nabc`;
const vertexIn = (location: string): UserApiKeys => ({
    vertex: JSON.stringify({
        type: "service_account",
        project_id: "legal-prod",
        private_key: FAKE_PRIVATE_KEY,
        client_email: "mike@legal-prod.iam.gserviceaccount.com",
    }),
    providerSettings: { vertex: { location } },
});

describe("without a data policy", () => {
    it("allows every model, as before", () => {
        expect(modelPolicyDenial("claude-sonnet-5-5")).toBeNull();
        expect(modelPolicyDenial("bedrock/global.anthropic.claude-sonnet-5-5", bedrockIn("us-east-1"))).toBeNull();
        expect(modelPolicyDenial("ollama/gpt-oss:120b-cloud")).toBeNull();
    });
});

describe("MODEL_PROVIDERS_ALLOWED", () => {
    it("refuses a provider that is not listed", () => {
        vi.stubEnv("MODEL_PROVIDERS_ALLOWED", "bedrock,ollama");
        expect(modelPolicyDenial("claude-sonnet-5-5")).toBe(PROVIDER_NOT_ALLOWED_MESSAGE);
        expect(modelPolicyDenial("gpt-6.1-sol")).toBe(PROVIDER_NOT_ALLOWED_MESSAGE);
        expect(modelPolicyDenial("openrouter/anthropic/claude-sonnet-5.5")).toBe(
            PROVIDER_NOT_ALLOWED_MESSAGE,
        );
        expect(modelPolicyDenial("ollama/bielik")).toBeNull();
    });
});

describe("MODEL_REGIONS_ALLOWED", () => {
    it("refuses providers it cannot place unless the operator names them", () => {
        vi.stubEnv("MODEL_REGIONS_ALLOWED", "eu-*");
        expect(modelPolicyDenial("claude-sonnet-5-5", { claude: "k" })).toBe(
            PROVIDER_NOT_ALLOWED_MESSAGE,
        );
        vi.stubEnv("MODEL_PROVIDERS_ALLOWED", "mistral");
        expect(modelPolicyDenial("mistral-large-4", { mistral: "k" })).toBeNull();
    });

    it("checks a Bedrock key's region and the inference profile's geography", () => {
        vi.stubEnv("MODEL_REGIONS_ALLOWED", "eu-*");
        const eu = bedrockIn("eu-central-1");
        expect(modelPolicyDenial("bedrock/anthropic.claude-sonnet-5-5-v1:0", eu)).toBeNull();
        expect(modelPolicyDenial("bedrock/eu.anthropic.claude-sonnet-5-5-v1:0", eu)).toBeNull();
        expect(modelPolicyDenial("bedrock/global.anthropic.claude-sonnet-5-5-v1:0", eu)).toBe(
            REGION_NOT_ALLOWED_MESSAGE,
        );
        expect(modelPolicyDenial("bedrock/us.anthropic.claude-sonnet-5-5-v1:0", eu)).toBe(
            REGION_NOT_ALLOWED_MESSAGE,
        );
        expect(
            modelPolicyDenial("bedrock/anthropic.claude-sonnet-5-5-v1:0", bedrockIn("us-east-1")),
        ).toBe(REGION_NOT_ALLOWED_MESSAGE);
    });

    it("needs the geography's wildcard for a cross-region profile", () => {
        vi.stubEnv("MODEL_REGIONS_ALLOWED", "eu-central-1");
        const frankfurt = bedrockIn("eu-central-1");
        expect(modelPolicyDenial("bedrock/anthropic.claude-sonnet-5-5-v1:0", frankfurt)).toBeNull();
        // An eu. profile may route to Paris or Stockholm, outside the list.
        expect(modelPolicyDenial("bedrock/eu.anthropic.claude-sonnet-5-5-v1:0", frankfurt)).toBe(
            REGION_NOT_ALLOWED_MESSAGE,
        );
    });

    it("reads Bedrock ARNs: foundation models run in region, application profiles are refused", () => {
        vi.stubEnv("MODEL_REGIONS_ALLOWED", "eu-*");
        const eu = bedrockIn("eu-central-1");
        expect(
            modelPolicyDenial(
                "bedrock/arn:aws:bedrock:eu-central-1::foundation-model/anthropic.claude-sonnet-5-5-v1:0",
                eu,
            ),
        ).toBeNull();
        expect(
            modelPolicyDenial(
                "bedrock/arn:aws:bedrock:eu-central-1:123456789012:inference-profile/global.anthropic.claude-sonnet-5-5-v1:0",
                eu,
            ),
        ).toBe(REGION_NOT_ALLOWED_MESSAGE);
        expect(
            modelPolicyDenial(
                "bedrock/arn:aws:bedrock:eu-central-1:123456789012:application-inference-profile/abc123",
                eu,
            ),
        ).toBe(REGION_NOT_ALLOWED_MESSAGE);
    });

    it("checks a Vertex location", () => {
        vi.stubEnv("MODEL_REGIONS_ALLOWED", "europe-*");
        expect(modelPolicyDenial("vertex/gemini-3.8-flash", vertexIn("europe-west4"))).toBeNull();
        expect(modelPolicyDenial("vertex/gemini-3.8-flash", vertexIn("global"))).toBe(
            REGION_NOT_ALLOWED_MESSAGE,
        );
        expect(modelPolicyDenial("vertex/gemini-3.8-flash", vertexIn("us-central1"))).toBe(
            REGION_NOT_ALLOWED_MESSAGE,
        );
    });

    it("requires a listed host for endpoint providers", () => {
        vi.stubEnv("MODEL_REGIONS_ALLOWED", "eu-*");
        const azure = (endpoint: string): UserApiKeys => ({
            azure: "k",
            providerSettings: { azure: { endpoint } },
        });
        expect(modelPolicyDenial("azure/gpt-6-luna", azure("kancelaria"))).toBe(
            ENDPOINT_NOT_ALLOWED_MESSAGE,
        );
        vi.stubEnv("MODEL_ENDPOINT_HOSTS_ALLOWED", "kancelaria.openai.azure.com");
        expect(modelPolicyDenial("azure/gpt-6-luna", azure("kancelaria"))).toBeNull();
        expect(modelPolicyDenial("azure/gpt-6-luna", azure("elsewhere"))).toBe(
            ENDPOINT_NOT_ALLOWED_MESSAGE,
        );
        expect(
            modelPolicyDenial("custom/llama", {
                custom: "k",
                providerSettings: { custom: { baseUrl: "https://llm.example.com/v1" } },
            }),
        ).toBe(ENDPOINT_NOT_ALLOWED_MESSAGE);
    });

    it("refuses Ollama's cloud models but keeps local ones", () => {
        vi.stubEnv("MODEL_REGIONS_ALLOWED", "eu-*");
        expect(modelPolicyDenial("ollama/bielik:11b")).toBeNull();
        expect(modelPolicyDenial("ollama/gpt-oss:120b-cloud")).toBe(REGION_NOT_ALLOWED_MESSAGE);
        vi.stubEnv("OLLAMA_BASE_URL", "https://ollama.com/v1");
        expect(modelPolicyDenial("ollama/bielik:11b")).toBe(REGION_NOT_ALLOWED_MESSAGE);
    });
});

describe("a local-only workspace", () => {
    const local: UserApiKeys = { claude: "k", localOnly: true, ...bedrockIn("eu-central-1") };

    it("runs only local models, even where the deployment allows cloud ones", () => {
        expect(modelPolicyDenial("claude-sonnet-5-5", local)).toBe(LOCAL_ONLY_MESSAGE);
        expect(modelPolicyDenial("bedrock/anthropic.claude-sonnet-5-5-v1:0", local)).toBe(
            LOCAL_ONLY_MESSAGE,
        );
        expect(modelPolicyDenial("ollama/bielik:11b", local)).toBeNull();
        expect(modelPolicyDenial("ollama/gpt-oss:120b-cloud", local)).toBe(LOCAL_ONLY_MESSAGE);
    });

    it("still answers to the deployment's provider list", () => {
        vi.stubEnv("MODEL_PROVIDERS_ALLOWED", "bedrock");
        expect(modelPolicyDenial("ollama/bielik:11b", local)).toBe(PROVIDER_NOT_ALLOWED_MESSAGE);
    });
});

describe("the model layer's gate", () => {
    it("refuses before anything is sent", async () => {
        vi.stubEnv("MODEL_PROVIDERS_ALLOWED", "bedrock");
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        await expect(
            streamWithProvider({
                model: "claude-sonnet-5-5",
                systemPrompt: "",
                messages: [{ role: "user", content: "privileged facts" }],
                apiKeys: { claude: "k" },
            }),
        ).rejects.toBeInstanceOf(ProviderConfigurationError);
        await expect(
            completeWithProvider({ model: "claude-sonnet-5-5", user: "privileged facts", apiKeys: { claude: "k" } }),
        ).rejects.toThrow(PROVIDER_NOT_ALLOWED_MESSAGE);
        await expect(
            completeWithProvider({ model: "bedrock/anthropic.claude-sonnet-5-5-v1:0", user: "x", apiKeys: { localOnly: true } }),
        ).rejects.toThrow(LOCAL_ONLY_MESSAGE);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("throws a user-facing configuration error", () => {
        expect(() => assertModelAllowed("claude-sonnet-5-5", { localOnly: true })).toThrow(
            ProviderConfigurationError,
        );
        expect(() => assertModelAllowed("ollama/bielik", { localOnly: true })).not.toThrow();
    });
});

describe("modelDestination", () => {
    it("names the provider and, when known, where it runs", () => {
        expect(modelDestination("ollama/bielik:11b")).toBe("ollama:local");
        expect(modelDestination("ollama/gpt-oss:120b-cloud")).toBe("ollama:cloud");
        expect(
            modelDestination("bedrock/eu.anthropic.claude-sonnet-5-5-v1:0", bedrockIn("eu-central-1")),
        ).toBe("bedrock:eu-central-1");
        expect(modelDestination("vertex/gemini-3.8-flash", vertexIn("europe-west4"))).toBe(
            "vertex:europe-west4",
        );
        expect(
            modelDestination("azure/gpt-6-luna", {
                azure: "k",
                providerSettings: { azure: { endpoint: "kancelaria" } },
            }),
        ).toBe("azure:kancelaria.openai.azure.com");
        expect(modelDestination("claude-sonnet-5-5")).toBe("claude");
        expect(modelDestination("not-a-model")).toBeNull();
    });
});
