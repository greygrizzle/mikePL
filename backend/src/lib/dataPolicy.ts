// The deployment's data policy: where the work done in Mike may be sent.
//
// An operator who must keep client material inside a jurisdiction (GDPR data
// residency, a lawyer's duty of professional secrecy) sets these variables
// once in backend/.env, and no person or organization can choose a model,
// region, endpoint or search that falls outside them. Unset, every variable
// leaves today's behavior unchanged. See docs/data-policy.md.
//
//   MODEL_PROVIDERS_ALLOWED      providers whose models may run at all
//   MODEL_REGIONS_ALLOWED        cloud regions model requests may run in
//   MODEL_ENDPOINT_HOSTS_ALLOWED endpoint hosts (Azure, custom, configured)
//   WEB_SEARCH_DISABLED          no web search or page reading anywhere
//   PSEUDONYMIZE_IDENTIFIERS     replace PESEL, NIP, account numbers and other
//                                identifiers before text reaches a cloud model
//
// Shared kernel and deliberately a leaf: lib/desktop.ts, the credential
// store and the model layer all read it, so it imports nothing of Mike's.

export type DataPolicy = {
    /** Lowercased provider ids; null when every provider may run. */
    modelProviders: ReadonlySet<string> | null;
    /** Lowercased region patterns ("eu-*", "europe-west4"); null when unrestricted. */
    modelRegions: readonly string[] | null;
    /** Lowercased hostnames; null when unrestricted. */
    endpointHosts: ReadonlySet<string> | null;
    webSearchDisabled: boolean;
    /** Identifiers are pseudonymized for every cloud model (llm/pseudonymize). */
    pseudonymizeIdentifiers: boolean;
};

/** Every model provider Mike knows, as MODEL_PROVIDERS_ALLOWED names them. */
export const MODEL_POLICY_PROVIDERS = [
    "claude",
    "gemini",
    "openai",
    "mistral",
    "openai-compatible",
    "openrouter",
    "vercel",
    "opencode-go",
    "bedrock",
    "azure",
    "azure-foundry",
    "vertex",
    "xai",
    "custom",
    "ollama",
] as const;

function list(value: string | undefined): string[] {
    return (value ?? "")
        .split(",")
        .map((entry) => entry.trim().toLowerCase())
        .filter(Boolean);
}

function truthy(value: string | undefined): boolean {
    return /^(1|true|yes|on)$/i.test(value?.trim() ?? "");
}

/** The policy the environment declares. Read on every call: tests and the desktop set env late. */
export function dataPolicy(env: NodeJS.ProcessEnv = process.env): DataPolicy {
    const providers = list(env.MODEL_PROVIDERS_ALLOWED);
    const regions = list(env.MODEL_REGIONS_ALLOWED);
    const hosts = list(env.MODEL_ENDPOINT_HOSTS_ALLOWED).map((host) =>
        host.replace(/\.$/, ""),
    );
    return {
        modelProviders: providers.length ? new Set(providers) : null,
        modelRegions: regions.length ? regions : null,
        endpointHosts: hosts.length ? new Set(hosts) : null,
        webSearchDisabled: truthy(env.WEB_SEARCH_DISABLED),
        pseudonymizeIdentifiers: truthy(env.PSEUDONYMIZE_IDENTIFIERS),
    };
}

/** Whether any model restriction is in force, so offered-provider lists must be sent. */
export function restrictsModelProviders(policy: DataPolicy = dataPolicy()): boolean {
    return policy.modelProviders !== null || policy.modelRegions !== null;
}

/**
 * Whether the deployment lets `provider`'s models run at all. Under a region
 * policy a provider Mike cannot place in a region runs only when the operator
 * names it in MODEL_PROVIDERS_ALLOWED, which is their statement that its
 * processing location is acceptable (Mistral's EU platform, say).
 */
export function isModelProviderAllowed(
    provider: string,
    policy: DataPolicy = dataPolicy(),
): boolean {
    const id = provider.toLowerCase();
    if (policy.modelProviders) return policy.modelProviders.has(id);
    if (policy.modelRegions) return REGION_AWARE_PROVIDERS.has(id);
    return true;
}

/**
 * Providers whose processing location Mike can check against
 * MODEL_REGIONS_ALLOWED itself: a cloud region (Bedrock, Vertex), an
 * endpoint host the operator lists (Azure, custom and configured endpoints)
 * or this machine's network (Ollama).
 */
export const REGION_AWARE_PROVIDERS: ReadonlySet<string> = new Set([
    "bedrock",
    "vertex",
    "azure",
    "azure-foundry",
    "custom",
    "openai-compatible",
    "ollama",
]);

/** Whether `region` (an AWS region, a Vertex location) matches one of the patterns. */
export function regionMatches(region: string, patterns: readonly string[]): boolean {
    const value = region.trim().toLowerCase();
    if (!value) return false;
    return patterns.some((pattern) =>
        pattern.endsWith("*")
            ? value.startsWith(pattern.slice(0, -1))
            : value === pattern,
    );
}

/** Whether an endpoint host is listed. A listed host does not admit its subdomains. */
export function endpointHostAllowed(host: string, policy: DataPolicy = dataPolicy()): boolean {
    if (!policy.endpointHosts) return true;
    return policy.endpointHosts.has(host.trim().toLowerCase().replace(/\.$/, ""));
}

/** Whether endpoint providers must name a listed host. */
export function endpointHostsRequired(policy: DataPolicy = dataPolicy()): boolean {
    return policy.endpointHosts !== null || policy.modelRegions !== null;
}

/**
 * Configuration mistakes and gaps worth an operator's attention, without any
 * secret: logged once at startup so a policy that does less than it seems to
 * is not discovered after client material has left.
 */
export function dataPolicyWarnings(env: NodeJS.ProcessEnv = process.env): string[] {
    const policy = dataPolicy(env);
    const warnings: string[] = [];
    const known = new Set<string>(MODEL_POLICY_PROVIDERS);
    for (const provider of policy.modelProviders ?? []) {
        if (!known.has(provider))
            warnings.push(
                `MODEL_PROVIDERS_ALLOWED names "${provider}", which is not a model provider Mike knows.`,
            );
    }
    if (policy.modelRegions && policy.modelProviders) {
        const unplaced = [...policy.modelProviders].filter(
            (provider) => known.has(provider) && !REGION_AWARE_PROVIDERS.has(provider),
        );
        if (unplaced.length)
            warnings.push(
                `MODEL_REGIONS_ALLOWED cannot be checked for ${unplaced.join(", ")}: their requests run wherever the provider runs them. Keep them only with a data processing agreement that fixes the location.`,
            );
    }
    if (endpointHostsRequired(policy) && !policy.endpointHosts) {
        const endpointProviders = ["azure", "azure-foundry", "custom", "openai-compatible"].filter(
            (provider) => isModelProviderAllowed(provider, policy),
        );
        if (endpointProviders.length)
            warnings.push(
                `MODEL_ENDPOINT_HOSTS_ALLOWED is empty, so ${endpointProviders.join(", ")} cloud endpoints are refused.`,
            );
    }
    if (restrictsModelProviders(policy)) {
        const sentryOn =
            !truthy(env.SENTRY_DISABLED) && !truthy(env.MIKE_BUILD_SENTRY_DISABLED);
        if (sentryOn && !env.SENTRY_DSN?.trim())
            warnings.push(
                "Error reports still go to the Mike project's Sentry. Set SENTRY_DISABLED=true or SENTRY_DSN to a project you control.",
            );
        if (!policy.webSearchDisabled)
            warnings.push(
                "Web search is not disabled for the deployment: people who turn it on send search queries to the search provider. Set WEB_SEARCH_DISABLED=true to prevent it.",
            );
    }
    return warnings;
}
