/**
 * Microsoft 365 sign-in for the native Microsoft connectors: OAuth 2.0
 * authorization code with PKCE against the organization's own Entra ID
 * tenant (single-tenant app registration), a per-user delegated grant with a
 * refresh token, encrypted at rest. Each connected service (`provider`) keeps
 * its own grant per person and workspace, so SharePoint can be connected
 * without granting mail access and the other way round.
 *
 * Only the configured tenant can sign in: the authority is
 * login.microsoftonline.com/<tenant id>, never /common or /organizations,
 * and the ID token's `tid` must match it. A personal Microsoft account or
 * another firm's tenant cannot connect.
 */
import crypto from "crypto";
import { createServerSupabase, type Db } from "../supabase";
import {
    base64Url,
    decryptString,
    encryptString,
    stateHash,
} from "../mcp/client";
import { ConnectorSetupError } from "../mcp/errors";
import { type ConnectorOwner, workspaceFilter } from "../connectorOwner";
import {
    connectorSettingsPatch,
    toggleDisabledTool,
    type NativeConnectorSettings,
} from "./connectorSettings";
import { AppError } from "../appError";
import { MicrosoftUserError, microsoftRequest } from "./microsoftHttp";

export type MicrosoftProvider = "sharepoint";

const LOGIN_HOST = "https://login.microsoftonline.com";
const GRAPH_SCOPE_PREFIX = "https://graph.microsoft.com/";
const TOKENS_TABLE = "user_microsoft_tokens";
const STATES_TABLE = "microsoft_oauth_states";
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
/** Refresh when within this window of expiry so in-flight calls don't 401. */
const TOKEN_REFRESH_LEEWAY_MS = 60 * 1000;

/** Delegated Graph permissions each service asks for, all read-only. */
const PROVIDER_SCOPES: Record<MicrosoftProvider, readonly string[]> = {
    sharepoint: ["Files.Read.All", "Sites.Read.All"],
};

const PROVIDER_NAMES: Record<MicrosoftProvider, string> = {
    sharepoint: "SharePoint",
};

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class MicrosoftAuthRequiredError extends MicrosoftUserError {
    code = "microsoft_auth_required";
    constructor(message = "SharePoint is not connected for this account.") {
        super(message);
    }
}

export function microsoftOAuthEnv(): {
    tenantId?: string;
    clientId?: string;
    clientSecret?: string;
} {
    const tenantId = process.env.MICROSOFT_TENANT_ID?.trim().toLowerCase();
    return {
        // Only a directory (tenant) ID: a domain or a multi-tenant alias
        // (common, organizations, consumers) would let other tenants in.
        tenantId: tenantId && GUID.test(tenantId) ? tenantId : undefined,
        clientId: process.env.MICROSOFT_OAUTH_CLIENT_ID?.trim() || undefined,
        clientSecret:
            process.env.MICROSOFT_OAUTH_CLIENT_SECRET?.trim() || undefined,
    };
}

export function microsoftConfigured(): boolean {
    const env = microsoftOAuthEnv();
    return !!(env.tenantId && env.clientId && env.clientSecret);
}

/**
 * Operator-facing setup steps with this deployment's real redirect URI. Static
 * repo-authored text — see ConnectorSetupError for why that matters.
 */
export function microsoftSetupInstructions(redirectUri: string): string {
    return (
        "SharePoint needs an app registration in your Microsoft Entra ID tenant. " +
        "In the Entra admin center create one (App registrations → New registration, " +
        "Accounts in this organizational directory only, platform Web) with redirect URI " +
        `${redirectUri}, add the delegated Microsoft Graph permissions Files.Read.All ` +
        "and Sites.Read.All (grant admin consent if your tenant requires it), create a " +
        "client secret, then set MICROSOFT_TENANT_ID (the Directory (tenant) ID), " +
        "MICROSOFT_OAUTH_CLIENT_ID and MICROSOFT_OAUTH_CLIENT_SECRET in backend/.env " +
        "and restart. The redirect URI is derived from API_PUBLIC_URL."
    );
}

function endpoint(tenantId: string, path: "authorize" | "token"): string {
    return `${LOGIN_HOST}/${tenantId}/oauth2/v2.0/${path}`;
}

function requestedScope(provider: MicrosoftProvider): string {
    return [
        "openid",
        "profile",
        "email",
        "offline_access",
        ...PROVIDER_SCOPES[provider].map((scope) => GRAPH_SCOPE_PREFIX + scope),
    ].join(" ");
}

/**
 * Whether a granted scope string covers the service. Entra returns Graph
 * scopes either bare (`Files.Read.All`) or resource-qualified.
 */
export function microsoftScopeGrants(
    scope: unknown,
    provider: MicrosoftProvider,
): boolean {
    if (typeof scope !== "string") return false;
    const granted = new Set(
        scope
            .split(/\s+/)
            .filter(Boolean)
            .map((value) =>
                value.toLowerCase().startsWith(GRAPH_SCOPE_PREFIX)
                    ? value.slice(GRAPH_SCOPE_PREFIX.length).toLowerCase()
                    : value.toLowerCase(),
            ),
    );
    return PROVIDER_SCOPES[provider].every((needed) =>
        granted.has(needed.toLowerCase()),
    );
}

/**
 * Claims of the ID token from the token endpoint's own TLS response. It
 * identifies the account for display and tenant pinning only; nothing here
 * authenticates a Mike user.
 */
export function idTokenClaims(idToken: unknown): Record<string, unknown> {
    if (typeof idToken !== "string") return {};
    const payload = idToken.split(".")[1];
    if (!payload) return {};
    try {
        const claims = JSON.parse(
            Buffer.from(payload, "base64url").toString("utf8"),
        ) as unknown;
        return claims && typeof claims === "object"
            ? (claims as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
}

type StateConfig = { codeVerifier: string; redirectUri: string };

export async function startMicrosoftOAuth(
    provider: MicrosoftProvider,
    owner: ConnectorOwner,
    redirectUri: string,
    db: Db = createServerSupabase(),
): Promise<{ authorizationUrl: string }> {
    const env = microsoftOAuthEnv();
    if (!env.tenantId || !env.clientId || !env.clientSecret)
        throw new ConnectorSetupError(microsoftSetupInstructions(redirectUri));

    const { error: cleanupError } = await db
        .from(STATES_TABLE)
        .delete()
        .eq("user_id", owner.userId)
        .filter(...workspaceFilter(owner))
        .eq("provider", provider)
        .lt("expires_at", new Date().toISOString());
    if (cleanupError) throw cleanupError;

    const codeVerifier = base64Url(crypto.randomBytes(32));
    const codeChallenge = base64Url(
        crypto.createHash("sha256").update(codeVerifier).digest(),
    );
    const stateToken = base64Url(crypto.randomBytes(24));
    const encrypted = encryptString(
        JSON.stringify({ codeVerifier, redirectUri } satisfies StateConfig),
    );
    const { error } = await db.from(STATES_TABLE).insert({
        user_id: owner.userId,
        org_id: owner.orgId,
        provider,
        state_hash: stateHash(stateToken),
        encrypted_state_config: encrypted.encrypted,
        state_config_iv: encrypted.iv,
        state_config_tag: encrypted.tag,
        expires_at: new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString(),
    });
    if (error) throw error;

    const url = new URL(endpoint(env.tenantId, "authorize"));
    url.searchParams.set("client_id", env.clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_mode", "query");
    url.searchParams.set("scope", requestedScope(provider));
    url.searchParams.set("state", stateToken);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("prompt", "select_account");
    return { authorizationUrl: url.toString() };
}

function tokenSecretPatch(prefix: string, value: string) {
    const encrypted = encryptString(value);
    return {
        [`encrypted_${prefix}`]: encrypted.encrypted,
        [`${prefix}_iv`]: encrypted.iv,
        [`${prefix}_tag`]: encrypted.tag,
    };
}

export type MicrosoftTokenRow = {
    user_id: string;
    org_id?: string | null;
    provider: MicrosoftProvider;
    grant_id?: string;
    account_email?: string | null;
    account_id?: string | null;
    tenant_id?: string | null;
    encrypted_access_token: string | null;
    access_token_iv: string | null;
    access_token_tag: string | null;
    encrypted_refresh_token: string | null;
    refresh_token_iv: string | null;
    refresh_token_tag: string | null;
    scope: string | null;
    expires_at: string | null;
    enabled?: boolean | null;
    read_only?: boolean | null;
    require_write_approval?: boolean | null;
    disabled_tools?: string[] | null;
};

function tokenPatch(
    provider: MicrosoftProvider,
    token: Record<string, unknown>,
    existing?: MicrosoftTokenRow,
) {
    if (
        typeof token.access_token !== "string" ||
        !token.access_token ||
        typeof token.expires_in !== "number" ||
        !Number.isFinite(token.expires_in) ||
        token.expires_in <= 0
    )
        throw new Error("Invalid Microsoft token response");
    const scope = token.scope ?? existing?.scope;
    if (!microsoftScopeGrants(scope, provider))
        throw new MicrosoftAuthRequiredError(
            `${PROVIDER_NAMES[provider]} read permission is missing. Reconnect ${PROVIDER_NAMES[provider]}.`,
        );
    return {
        ...tokenSecretPatch("access_token", token.access_token),
        // Entra rotates refresh tokens; keep the old one only if none came.
        ...(typeof token.refresh_token === "string" && token.refresh_token
            ? tokenSecretPatch("refresh_token", token.refresh_token)
            : {
                  encrypted_refresh_token: existing?.encrypted_refresh_token,
                  refresh_token_iv: existing?.refresh_token_iv,
                  refresh_token_tag: existing?.refresh_token_tag,
              }),
        scope: String(scope),
        expires_at: new Date(
            Date.now() + token.expires_in * 1000,
        ).toISOString(),
        updated_at: new Date().toISOString(),
    };
}

async function tokenRequest(
    env: { tenantId: string; clientId: string; clientSecret: string },
    params: Record<string, string>,
): Promise<{ response: Response; token: Record<string, unknown> }> {
    const response = await microsoftRequest(endpoint(env.tenantId, "token"), {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            client_id: env.clientId,
            client_secret: env.clientSecret,
            ...params,
        }),
    });
    let token: Record<string, unknown> = {};
    try {
        token = (await response.json()) as Record<string, unknown>;
    } catch {
        /* a non-JSON error page is handled by the status below */
    }
    return { response, token };
}

export async function completeMicrosoftOAuth(
    provider: MicrosoftProvider,
    completingUserId: string,
    state: string,
    code: string,
    db: Db = createServerSupabase(),
): Promise<{ userId: string }> {
    const { data, error } = await db
        .from(STATES_TABLE)
        .select("*")
        .eq("state_hash", stateHash(state))
        .eq("user_id", completingUserId)
        .eq("provider", provider)
        .gt("expires_at", new Date().toISOString())
        .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error("OAuth state is invalid or expired.");

    const decrypted = decryptString(
        String(data.encrypted_state_config),
        String(data.state_config_iv),
        String(data.state_config_tag),
    );
    if (!decrypted) throw new Error("OAuth state could not be decrypted.");
    const config = JSON.parse(decrypted) as StateConfig;
    const env = microsoftOAuthEnv();
    if (!env.tenantId || !env.clientId || !env.clientSecret)
        throw new Error("Microsoft OAuth client is not configured.");

    const { response, token } = await tokenRequest(
        {
            tenantId: env.tenantId,
            clientId: env.clientId,
            clientSecret: env.clientSecret,
        },
        {
            grant_type: "authorization_code",
            code,
            redirect_uri: config.redirectUri,
            code_verifier: config.codeVerifier,
            scope: requestedScope(provider),
        },
    );
    if (!response.ok || typeof token.access_token !== "string")
        throw new AppError(
            response.status >= 500
                ? "microsoft.api_failed"
                : "microsoft.auth_failed",
            `Microsoft token exchange failed (HTTP ${response.status}).`,
            { cause: { status: response.status } },
        );

    const name = PROVIDER_NAMES[provider];
    if (
        !microsoftScopeGrants(token.scope, provider) ||
        typeof token.refresh_token !== "string" ||
        !token.refresh_token
    )
        throw new MicrosoftUserError(
            `${name} read access and offline access are required. Ask your Microsoft 365 administrator to approve the app, then connect again.`,
        );
    const claims = idTokenClaims(token.id_token);
    if (claims.tid !== env.tenantId)
        throw new MicrosoftUserError(
            `Sign in with your organization's Microsoft 365 account to connect ${name}.`,
            { kind: "microsoft.auth_failed" },
        );
    const email =
        typeof claims.preferred_username === "string"
            ? claims.preferred_username
            : typeof claims.email === "string"
              ? claims.email
              : null;
    const { data: completed, error: saveError } = await db.rpc(
        "complete_microsoft_oauth",
        {
            p_state_hash: stateHash(state),
            p_provider: provider,
            p_tokens: {
                ...tokenPatch(provider, token),
                account_email: email,
                account_id: typeof claims.oid === "string" ? claims.oid : null,
                tenant_id: env.tenantId,
            },
        },
    );
    if (saveError) throw saveError;
    if (!completed)
        throw new MicrosoftUserError(
            `${name} authorization expired or was cancelled. Please connect again.`,
        );
    return { userId: String(data.user_id) };
}

export async function cancelMicrosoftOAuth(
    provider: MicrosoftProvider,
    owner: ConnectorOwner,
    state: string,
    db: Db = createServerSupabase(),
): Promise<void> {
    const { error } = await db
        .from(STATES_TABLE)
        .delete()
        .eq("user_id", owner.userId)
        .filter(...workspaceFilter(owner))
        .eq("provider", provider)
        .eq("state_hash", stateHash(state));
    if (error) throw error;
}

export async function loadMicrosoftTokenRow(
    provider: MicrosoftProvider,
    owner: ConnectorOwner,
    db: Db,
): Promise<MicrosoftTokenRow | null> {
    const { data, error } = await db
        .from(TOKENS_TABLE)
        .select("*")
        .eq("user_id", owner.userId)
        .filter(...workspaceFilter(owner))
        .eq("provider", provider)
        .maybeSingle();
    if (error) throw error;
    return (data as MicrosoftTokenRow | null) ?? null;
}

/**
 * Whether the Microsoft tables exist. PostgREST answers PGRST205 for a table
 * missing from its schema cache, Postgres 42P01: the migration is missing,
 * which is not the same as "not connected".
 */
export async function microsoftSchemaReady(
    owner: ConnectorOwner,
    db: Db,
): Promise<boolean> {
    for (const table of [TOKENS_TABLE, STATES_TABLE]) {
        const { error } = await db
            .from(table)
            .select("user_id")
            .eq("user_id", owner.userId)
            .limit(1);
        if (!error) continue;
        const code = (error as { code?: unknown }).code;
        if (code === "PGRST205" || code === "42P01") return false;
        throw error;
    }
    return true;
}

/** Settings live on the grant row, so they exist only while connected. */
export async function updateMicrosoftSettings(
    provider: MicrosoftProvider,
    owner: ConnectorOwner,
    settings: NativeConnectorSettings,
    db: Db = createServerSupabase(),
): Promise<void> {
    const patch = connectorSettingsPatch(settings);
    if (!Object.keys(patch).length) return;
    const { data, error } = await db
        .from(TOKENS_TABLE)
        .update({ ...patch, updated_at: new Date().toISOString() })
        .eq("user_id", owner.userId)
        .filter(...workspaceFilter(owner))
        .eq("provider", provider)
        .select("user_id")
        .maybeSingle();
    if (error) throw error;
    if (!data)
        throw new MicrosoftUserError(`Connect ${PROVIDER_NAMES[provider]} first.`);
}

export async function setMicrosoftToolEnabled(
    provider: MicrosoftProvider,
    owner: ConnectorOwner,
    toolName: string,
    enabled: boolean,
    db: Db = createServerSupabase(),
): Promise<void> {
    const row = await loadMicrosoftTokenRow(provider, owner, db);
    if (!row?.encrypted_access_token)
        throw new MicrosoftUserError(`Connect ${PROVIDER_NAMES[provider]} first.`);
    const next = toggleDisabledTool(row.disabled_tools ?? [], toolName, enabled);
    // Scoped to the grant that was read, so a connection replaced in between
    // does not inherit a list computed from the old one.
    let update = db
        .from(TOKENS_TABLE)
        .update({ disabled_tools: next, updated_at: new Date().toISOString() })
        .eq("user_id", owner.userId)
        .filter(...workspaceFilter(owner))
        .eq("provider", provider);
    if (row.grant_id) update = update.eq("grant_id", row.grant_id);
    const { error } = await update;
    if (error) throw error;
}

/**
 * Removes this service's local grant and pending sign-ins atomically. The
 * Entra consent itself stays: the person or an administrator removes the app
 * in My Apps / Enterprise applications, which also ends other services.
 */
export async function disconnectMicrosoft(
    provider: MicrosoftProvider,
    owner: ConnectorOwner,
    db: Db = createServerSupabase(),
): Promise<void> {
    const { error } = await db.rpc("disconnect_microsoft", {
        p_user_id: owner.userId,
        p_provider: provider,
        p_org_id: owner.orgId,
    });
    if (error) throw error;
}

/** A usable Graph access token, refreshed first when it is near expiry. */
export async function getMicrosoftAccessToken(
    provider: MicrosoftProvider,
    owner: ConnectorOwner,
    db: Db,
): Promise<string> {
    const name = PROVIDER_NAMES[provider];
    const row = await loadMicrosoftTokenRow(provider, owner, db);
    if (!row?.encrypted_access_token)
        throw new MicrosoftAuthRequiredError(
            `${name} is not connected for this account.`,
        );

    const expiresAt = row.expires_at ? Date.parse(row.expires_at) : 0;
    const accessToken = decryptString(
        row.encrypted_access_token,
        row.access_token_iv,
        row.access_token_tag,
    );
    if (expiresAt - Date.now() > TOKEN_REFRESH_LEEWAY_MS && accessToken)
        return accessToken;

    const refreshToken = decryptString(
        row.encrypted_refresh_token,
        row.refresh_token_iv,
        row.refresh_token_tag,
    );
    if (!refreshToken)
        throw new MicrosoftAuthRequiredError(
            `${name} access expired. Reconnect ${name}.`,
        );
    const env = microsoftOAuthEnv();
    if (!env.tenantId || !env.clientId || !env.clientSecret)
        throw new MicrosoftAuthRequiredError(
            `${name} is not configured on this server.`,
        );
    // A grant made for another tenant (the operator changed MICROSOFT_TENANT_ID)
    // must not be refreshed against the new one.
    if (row.tenant_id && row.tenant_id !== env.tenantId)
        throw new MicrosoftAuthRequiredError(
            `${name} was connected to a different Microsoft 365 organization. Reconnect ${name}.`,
        );

    const { response, token } = await tokenRequest(
        {
            tenantId: env.tenantId,
            clientId: env.clientId,
            clientSecret: env.clientSecret,
        },
        {
            grant_type: "refresh_token",
            refresh_token: refreshToken,
            scope: requestedScope(provider),
        },
    );
    if (!response.ok || typeof token.access_token !== "string") {
        // Revoked, expired, or blocked by a Conditional Access policy that
        // needs a fresh sign-in: unrecoverable without the person, so drop
        // the grant and show "not connected" instead of failing every call.
        if (token.error === "invalid_grant") {
            const { error } = await db
                .from(TOKENS_TABLE)
                .delete()
                .eq("user_id", owner.userId)
                .filter(...workspaceFilter(owner))
                .eq("provider", provider)
                .eq("encrypted_refresh_token", row.encrypted_refresh_token);
            if (error) throw error;
            throw new MicrosoftAuthRequiredError(
                `${name} access was revoked or needs a new sign-in. Reconnect ${name}.`,
            );
        }
        throw new AppError(
            response.status >= 500
                ? "microsoft.api_failed"
                : "microsoft.auth_failed",
            `Microsoft token refresh failed (HTTP ${response.status}).`,
            { cause: { status: response.status } },
        );
    }
    // Compare-and-set: a refresh must not recreate a disconnected grant or
    // overwrite a newer one from another tab or another account.
    const patch = tokenPatch(provider, token, row);
    const { data: updated, error } = await db
        .from(TOKENS_TABLE)
        .update(patch)
        .eq("user_id", owner.userId)
        .filter(...workspaceFilter(owner))
        .eq("provider", provider)
        .eq("encrypted_access_token", row.encrypted_access_token)
        .select("user_id")
        .maybeSingle();
    if (error) throw error;
    if (!updated) {
        // Another request refreshed first; use its token if it is fresh.
        const current = await loadMicrosoftTokenRow(provider, owner, db);
        if (
            current &&
            current.grant_id === row.grant_id &&
            Date.parse(current.expires_at ?? "") - Date.now() >
                TOKEN_REFRESH_LEEWAY_MS
        ) {
            const access = decryptString(
                current.encrypted_access_token,
                current.access_token_iv,
                current.access_token_tag,
            );
            if (access) return access;
        }
        throw new MicrosoftAuthRequiredError();
    }
    return String(token.access_token);
}
