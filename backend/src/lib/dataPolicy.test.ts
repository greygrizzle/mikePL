import { afterEach, describe, expect, it, vi } from "vitest";
import {
    dataPolicy,
    dataPolicyWarnings,
    endpointHostAllowed,
    isModelProviderAllowed,
    regionMatches,
    restrictsModelProviders,
} from "./dataPolicy";
import { isProviderOffered, notOfferedMessage } from "./desktop";

afterEach(() => vi.unstubAllEnvs());

describe("dataPolicy", () => {
    it("leaves everything allowed when nothing is set", () => {
        const policy = dataPolicy({});
        expect(policy).toEqual({
            modelProviders: null,
            modelRegions: null,
            endpointHosts: null,
            webSearchDisabled: false,
            pseudonymizeIdentifiers: false,
        });
        expect(restrictsModelProviders(policy)).toBe(false);
        expect(isModelProviderAllowed("claude", policy)).toBe(true);
    });

    it("reads lists case-insensitively and ignores blanks", () => {
        const policy = dataPolicy({
            MODEL_PROVIDERS_ALLOWED: " Bedrock, ,MISTRAL ",
            MODEL_REGIONS_ALLOWED: "EU-*",
            MODEL_ENDPOINT_HOSTS_ALLOWED: "Kancelaria.OpenAI.Azure.com.",
            WEB_SEARCH_DISABLED: "true",
        });
        expect([...(policy.modelProviders ?? [])]).toEqual(["bedrock", "mistral"]);
        expect(policy.modelRegions).toEqual(["eu-*"]);
        expect(endpointHostAllowed("kancelaria.openai.azure.com", policy)).toBe(true);
        expect(endpointHostAllowed("other.openai.azure.com", policy)).toBe(false);
        expect(policy.webSearchDisabled).toBe(true);
    });

    it("allows only listed providers when a list is set", () => {
        const policy = dataPolicy({ MODEL_PROVIDERS_ALLOWED: "bedrock,ollama" });
        expect(isModelProviderAllowed("bedrock", policy)).toBe(true);
        expect(isModelProviderAllowed("claude", policy)).toBe(false);
        expect(isModelProviderAllowed("openrouter", policy)).toBe(false);
    });

    it("under a region policy alone, allows only providers Mike can place in a region", () => {
        const policy = dataPolicy({ MODEL_REGIONS_ALLOWED: "eu-*,europe-*" });
        for (const provider of ["bedrock", "vertex", "azure", "custom", "ollama"])
            expect(isModelProviderAllowed(provider, policy)).toBe(true);
        for (const provider of ["claude", "openai", "gemini", "mistral", "openrouter", "xai"])
            expect(isModelProviderAllowed(provider, policy)).toBe(false);
    });

    it("lets an operator vouch for a provider it cannot place by naming it", () => {
        const policy = dataPolicy({
            MODEL_REGIONS_ALLOWED: "eu-*",
            MODEL_PROVIDERS_ALLOWED: "mistral,bedrock",
        });
        expect(isModelProviderAllowed("mistral", policy)).toBe(true);
        expect(isModelProviderAllowed("claude", policy)).toBe(false);
    });
});

describe("regionMatches", () => {
    it.each([
        ["eu-central-1", ["eu-*"], true],
        ["europe-west4", ["eu-*"], false],
        ["europe-west4", ["europe-*"], true],
        ["eu-central-1", ["eu-central-1"], true],
        ["eu-central-2", ["eu-central-1"], false],
        ["us-east-1", ["eu-*", "europe-*"], false],
        ["global", ["eu-*"], false],
        ["global", ["*"], true],
        ["", ["*"], false],
    ])("%s against %j is %s", (region, patterns, expected) => {
        expect(regionMatches(region, patterns)).toBe(expected);
    });
});

describe("dataPolicyWarnings", () => {
    it("says nothing for a deployment without a policy", () => {
        expect(dataPolicyWarnings({})).toEqual([]);
    });

    it("names unknown providers, unplaced providers, Sentry and web search", () => {
        const warnings = dataPolicyWarnings({
            MODEL_REGIONS_ALLOWED: "eu-*",
            MODEL_PROVIDERS_ALLOWED: "bedrock,mistral,claudee",
        });
        expect(warnings.join("\n")).toMatch(/"claudee"/);
        expect(warnings.join("\n")).toMatch(/cannot be checked for mistral/);
        expect(warnings.join("\n")).toMatch(/Sentry/);
        expect(warnings.join("\n")).toMatch(/WEB_SEARCH_DISABLED/);
    });

    it("is satisfied by a complete EU policy", () => {
        expect(
            dataPolicyWarnings({
                MODEL_REGIONS_ALLOWED: "eu-*",
                MODEL_PROVIDERS_ALLOWED: "bedrock,azure,ollama",
                MODEL_ENDPOINT_HOSTS_ALLOWED: "kancelaria.openai.azure.com",
                WEB_SEARCH_DISABLED: "true",
                SENTRY_DISABLED: "true",
            }),
        ).toEqual([]);
    });

    it("warns that endpoint providers are refused without a host list", () => {
        const warnings = dataPolicyWarnings({
            MODEL_REGIONS_ALLOWED: "eu-*",
            WEB_SEARCH_DISABLED: "true",
            SENTRY_DSN: "https://key@sentry.example/1",
        });
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toMatch(/MODEL_ENDPOINT_HOSTS_ALLOWED is empty/);
    });
});

describe("offered providers", () => {
    it("takes model providers and search services the policy rules out off the list", () => {
        vi.stubEnv("MODEL_PROVIDERS_ALLOWED", "bedrock");
        vi.stubEnv("WEB_SEARCH_DISABLED", "true");
        expect(isProviderOffered("bedrock")).toBe(true);
        expect(isProviderOffered("claude")).toBe(false);
        expect(isProviderOffered("brave")).toBe(false);
        // Not a model provider or search service: the policy does not govern it.
        expect(isProviderOffered("courtlistener")).toBe(true);
        expect(notOfferedMessage("OpenRouter")).toMatch(/data policy/);
    });

    it("offers everything on the web without a policy", () => {
        for (const provider of ["claude", "vercel", "brave", "courtlistener"])
            expect(isProviderOffered(provider)).toBe(true);
    });
});
