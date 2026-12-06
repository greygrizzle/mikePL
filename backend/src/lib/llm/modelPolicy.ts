// Whether a model request may leave for where it would go.
//
// Two rules decide, both enforced by the model layer itself
// (providers.ts) so that no caller can forget them:
//
//   - the deployment's data policy (lib/dataPolicy.ts): which providers,
//     cloud regions and endpoint hosts are allowed at all;
//   - a workspace that keeps its work on local models (`apiKeys.localOnly`,
//     set by the credential store for an organization whose data policy is
//     "local_only"): only Ollama on this deployment's own network and
//     models the operator declared `location: "local"`.
//
// The same answer hides unavailable models from selection
// (modelSelection.hasApiKeyForModel), so a picker and a request agree.

import {
    dataPolicy,
    endpointHostAllowed,
    endpointHostsRequired,
    isModelProviderAllowed,
    regionMatches,
    type DataPolicy,
} from "../dataPolicy";
import {
    azureCredentials,
    azureEndpointUrl,
    azureFoundryCredentials,
    bedrockCredentials,
    customEndpointCredentials,
    vertexCredentials,
} from "./cloudProviders";
import { bedrockModelId, providerForModel } from "./models";
import { ollamaBaseUrl, ollamaModelName } from "./providerConfig";
import { ProviderConfigurationError } from "./providerErrors";
import { getConfiguredModel } from "./registry";
import type { Provider, UserApiKeys } from "./types";

export const LOCAL_ONLY_MESSAGE =
    "This workspace keeps its work on local models. Select a local model.";
export const PROVIDER_NOT_ALLOWED_MESSAGE =
    "This deployment's data policy does not allow this model provider. Select another model.";
export const REGION_NOT_ALLOWED_MESSAGE =
    "This deployment's data policy does not allow the region this model would run in. Select another model or region.";
export const ENDPOINT_NOT_ALLOWED_MESSAGE =
    "This deployment's data policy does not allow this model's endpoint. Select another model.";

/** Bedrock cross-region inference profiles: the geography prefixing the model id. */
const BEDROCK_GEOGRAPHIES = new Set(["global", "us", "us-gov", "eu", "apac", "jp", "au", "ca"]);

/**
 * Where a Bedrock model id runs, as region patterns must admit it: a
 * geography's profile ("eu.anthropic…") routes across that whole geography,
 * so it needs the wildcard for it ("eu-*"); "global." needs "*". A plain
 * model id or foundation-model ARN runs in the key's own region. An
 * application inference profile does not show where it routes and is
 * refused.
 */
function bedrockRegionAllowed(model: string, region: string, patterns: readonly string[]): boolean {
    if (!regionMatches(region, patterns)) return false;
    let id = bedrockModelId(model);
    if (id.startsWith("arn:")) {
        const resource = id.split(":").slice(5).join(":");
        if (resource.startsWith("foundation-model/")) return true;
        if (!resource.startsWith("inference-profile/")) return false;
        id = resource.slice("inference-profile/".length);
    }
    const first = id.split(".")[0]?.toLowerCase() ?? "";
    if (!BEDROCK_GEOGRAPHIES.has(first)) return true;
    const wildcard = first === "global" ? "*" : `${first}-*`;
    return patterns.includes(wildcard) || patterns.includes("*");
}

function hostOf(url: string): string | null {
    try {
        return new URL(url).hostname.toLowerCase();
    } catch {
        return null;
    }
}

/** Ollama's hosted service, and models a local daemon forwards to it. */
function isOllamaCloud(model: string): boolean {
    const host = hostOf(ollamaBaseUrl());
    if (host === "ollama.com" || host?.endsWith(".ollama.com")) return true;
    const tag = ollamaModelName(model).split(":")[1] ?? "";
    return /(^|-)cloud$/i.test(tag);
}

function isLocalModel(model: string, provider: Provider): boolean {
    if (provider === "ollama") return !isOllamaCloud(model);
    if (provider === "openai-compatible")
        return getConfiguredModel(model)?.location === "local";
    return false;
}

/**
 * Whether `model` runs on the deployment's own machines: a local Ollama model
 * or a configured model declared local. Nothing sent to it leaves the firm.
 */
export function runsOnLocalModel(model: string): boolean {
    return isLocalModel(model, providerForModel(model));
}

/** The endpoint host an endpoint-scoped request would go to, or null when unknown. */
function endpointHost(model: string, provider: Provider, apiKeys?: UserApiKeys): string | null {
    if (provider === "azure") {
        const credentials = azureCredentials(apiKeys);
        return credentials ? azureEndpointUrl(credentials.endpoint).hostname.toLowerCase() : null;
    }
    if (provider === "azure-foundry") {
        const credentials = azureFoundryCredentials(apiKeys);
        return credentials ? hostOf(credentials.endpoint) : null;
    }
    if (provider === "custom") {
        const credentials = customEndpointCredentials(apiKeys);
        return credentials ? hostOf(credentials.baseUrl) : null;
    }
    const configured = getConfiguredModel(model);
    return configured ? hostOf(configured.baseUrl) : null;
}

/**
 * Why `model` may not run with `apiKeys`, as a sentence for the person, or
 * null when it may. Credentials that are missing altogether are not this
 * function's concern: the adapter reports those as it always has.
 */
export function modelPolicyDenial(
    model: string,
    apiKeys?: UserApiKeys,
    policy: DataPolicy = dataPolicy(),
): string | null {
    let provider: Provider;
    try {
        provider = providerForModel(model);
    } catch {
        return null; // An unknown id fails where it is resolved.
    }
    if (apiKeys?.localOnly && !isLocalModel(model, provider)) return LOCAL_ONLY_MESSAGE;
    if (!isModelProviderAllowed(provider, policy)) return PROVIDER_NOT_ALLOWED_MESSAGE;

    const regions = policy.modelRegions;
    if (provider === "ollama") {
        return regions && isOllamaCloud(model) ? REGION_NOT_ALLOWED_MESSAGE : null;
    }
    if (provider === "bedrock" && regions) {
        const credentials = bedrockCredentials(apiKeys);
        if (credentials && !bedrockRegionAllowed(model, credentials.region, regions))
            return REGION_NOT_ALLOWED_MESSAGE;
    }
    if (provider === "vertex" && regions) {
        const credentials = vertexCredentials(apiKeys);
        if (credentials && !regionMatches(credentials.location, regions))
            return REGION_NOT_ALLOWED_MESSAGE;
    }
    const endpointScoped =
        provider === "azure" ||
        provider === "azure-foundry" ||
        provider === "custom" ||
        (provider === "openai-compatible" && !isLocalModel(model, provider));
    if (endpointScoped && endpointHostsRequired(policy)) {
        const host = endpointHost(model, provider, apiKeys);
        // No credentials yet: nothing would be sent; the adapter says so.
        if (host === null) {
            if (provider === "openai-compatible") return ENDPOINT_NOT_ALLOWED_MESSAGE;
            return null;
        }
        if (!policy.endpointHosts || !endpointHostAllowed(host, policy))
            return ENDPOINT_NOT_ALLOWED_MESSAGE;
    }
    return null;
}

/** The model layer's gate: throws the denial as a setup instruction the person can act on. */
export function assertModelAllowed(model: string, apiKeys?: UserApiKeys): void {
    const denial = modelPolicyDenial(model, apiKeys);
    if (denial) throw new ProviderConfigurationError(denial);
}

/**
 * Where a request for `model` is processed, for the audit trail: the
 * provider and, when Mike knows it, the region or endpoint host ("local" for
 * this deployment's own models). No credential is part of it.
 */
export function modelDestination(model: string, apiKeys?: UserApiKeys): string | null {
    let provider: Provider;
    try {
        provider = providerForModel(model);
    } catch {
        return null;
    }
    if (isLocalModel(model, provider)) return `${provider}:local`;
    if (provider === "bedrock") {
        const region = bedrockCredentials(apiKeys)?.region;
        return region ? `bedrock:${region}` : provider;
    }
    if (provider === "vertex") {
        const location = vertexCredentials(apiKeys)?.location;
        return location ? `vertex:${location}` : provider;
    }
    if (provider === "ollama") return "ollama:cloud";
    const host =
        provider === "azure" ||
        provider === "azure-foundry" ||
        provider === "custom" ||
        provider === "openai-compatible"
            ? endpointHost(model, provider, apiKeys)
            : null;
    return host ? `${provider}:${host}` : provider;
}
