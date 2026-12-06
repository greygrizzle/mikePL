import { dataPolicy, isModelProviderAllowed, MODEL_POLICY_PROVIDERS } from "./dataPolicy";

/** Whether this backend is the one the desktop app runs on the user's own machine. */
export function isDesktopBackend(): boolean {
    return process.env.MIKE_DESKTOP_BACKEND === "1";
}

/**
 * Providers the desktop app does not offer. The Vercel AI Gateway: the
 * desktop would reach it through a different endpoint from the web's, where
 * its promise not to train on prompts is unverified.
 */
const NOT_OFFERED_ON_DESKTOP: ReadonlySet<string> = new Set(["vercel"]);

const WEB_SEARCH_SERVICES: ReadonlySet<string> = new Set(["brave", "tavily", "deepseek", "duckduckgo"]);

/**
 * Whether this backend offers `provider`: the web every one, the desktop all
 * but a few, and neither a model provider or search service the deployment's
 * data policy (lib/dataPolicy.ts) rules out.
 */
export function isProviderOffered(provider: string): boolean {
    if (isDesktopBackend() && NOT_OFFERED_ON_DESKTOP.has(provider)) return false;
    const policy = dataPolicy();
    if (WEB_SEARCH_SERVICES.has(provider)) return !policy.webSearchDisabled;
    if ((MODEL_POLICY_PROVIDERS as readonly string[]).includes(provider))
        return isModelProviderAllowed(provider, policy);
    return true;
}

/** What a request for a model of a provider the desktop app does not offer is told. */
export function notOfferedOnDesktopMessage(label: string): string {
    return `${label} models are not available in the desktop app. Select another model.`;
}

/** What a request for a model of a provider this backend does not offer is told. */
export function notOfferedMessage(label: string): string {
    return isDesktopBackend()
        ? notOfferedOnDesktopMessage(label)
        : `${label} models are not allowed by this deployment's data policy. Select another model.`;
}
