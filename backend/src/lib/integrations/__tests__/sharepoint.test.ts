import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../../supabase";
import { encryptString, decryptString, stateHash } from "../../mcp/client";
import { ConnectorSetupError } from "../../mcp/errors";
import { personalConnectorOwner } from "../../connectorOwner";
import {
    completeMicrosoftOAuth,
    getMicrosoftAccessToken,
    idTokenClaims,
    microsoftConfigured,
    microsoftScopeGrants,
    startMicrosoftOAuth,
} from "../microsoftAuth";
import { isSharePointDownloadUrl, microsoftHttpError } from "../microsoftHttp";
import {
    buildSharePointTools,
    executeSharePointToolCall,
    getSharePointStatus,
} from "../sharepoint";

const TENANT = "11111111-2222-3333-4444-555555555555";
const OTHER_TENANT = "99999999-2222-3333-4444-555555555555";
const owner = personalConnectorOwner("user-1");

type Row = Record<string, unknown>;

/** An in-memory stand-in for the two Microsoft tables and their RPCs. */
function microsoftDb(initial: { tokens?: Row[]; states?: Row[] } = {}) {
    const tokens = initial.tokens ?? [];
    const states = initial.states ?? [];
    const rpcs: { name: string; args: Row }[] = [];
    const db = {
        from(table: string) {
            const rows =
                table === "user_microsoft_tokens"
                    ? tokens
                    : table === "microsoft_oauth_states"
                      ? states
                      : null;
            if (!rows) throw new Error(`Unexpected table ${table}`);
            let action = "select";
            let patch: Row = {};
            let single = false;
            let limit = Infinity;
            const filters: ((row: Row) => boolean)[] = [];
            const query = {
                select: () => query,
                eq(key: string, value: unknown) {
                    filters.push((r) => r[key] === value);
                    return query;
                },
                filter(key: string, op: string, value: unknown) {
                    filters.push((r) =>
                        op === "is" ? (r[key] ?? null) === value : r[key] === value,
                    );
                    return query;
                },
                gt(key: string, value: string) {
                    filters.push((r) => String(r[key]) > value);
                    return query;
                },
                lt(key: string, value: string) {
                    filters.push((r) => String(r[key]) < value);
                    return query;
                },
                limit(value: number) {
                    limit = value;
                    return query;
                },
                maybeSingle() {
                    single = true;
                    return query;
                },
                delete() {
                    action = "delete";
                    return query;
                },
                update(value: Row) {
                    action = "update";
                    patch = value;
                    return query;
                },
                insert(value: Row) {
                    action = "insert";
                    patch = value;
                    return query;
                },
                then(resolve: (value: unknown) => unknown) {
                    const found = rows
                        .filter((r) => filters.every((f) => f(r)))
                        .slice(0, limit);
                    if (action === "delete")
                        for (const row of found) rows.splice(rows.indexOf(row), 1);
                    if (action === "update")
                        for (const row of found) Object.assign(row, patch);
                    if (action === "insert") rows.push({ ...patch });
                    return Promise.resolve({
                        data: single ? (found[0] ?? null) : found,
                        error: null,
                    }).then(resolve);
                },
            };
            return query;
        },
        async rpc(name: string, args: Row) {
            rpcs.push({ name, args });
            if (name === "complete_microsoft_oauth") {
                const index = states.findIndex(
                    (r) =>
                        r.state_hash === args.p_state_hash &&
                        r.provider === args.p_provider,
                );
                if (index < 0) return { data: false, error: null };
                const state = states.splice(index, 1)[0];
                tokens.push({
                    enabled: true,
                    disabled_tools: [],
                    grant_id: randomUUID(),
                    ...(args.p_tokens as Row),
                    user_id: state.user_id,
                    org_id: state.org_id ?? null,
                    provider: args.p_provider,
                });
                return { data: true, error: null };
            }
            throw new Error(`Unexpected RPC ${name}`);
        },
    } as unknown as Db;
    return { db, tokens, states, rpcs };
}

function tokenRow(overrides: Row = {}): Row {
    const access = encryptString("access-1");
    const refresh = encryptString("refresh-1");
    return {
        user_id: "user-1",
        org_id: null,
        provider: "sharepoint",
        grant_id: "grant-1",
        tenant_id: TENANT,
        encrypted_access_token: access.encrypted,
        access_token_iv: access.iv,
        access_token_tag: access.tag,
        encrypted_refresh_token: refresh.encrypted,
        refresh_token_iv: refresh.iv,
        refresh_token_tag: refresh.tag,
        scope: "Files.Read.All Sites.Read.All openid profile email",
        expires_at: new Date(Date.now() + 3600_000).toISOString(),
        enabled: true,
        disabled_tools: [],
        ...overrides,
    };
}

function idToken(claims: Row): string {
    const part = (value: Row) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
    return `${part({ alg: "RS256" })}.${part(claims)}.signature`;
}

const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });

beforeEach(() => {
    vi.stubEnv("MICROSOFT_TENANT_ID", TENANT);
    vi.stubEnv("MICROSOFT_OAUTH_CLIENT_ID", "client-id");
    vi.stubEnv("MICROSOFT_OAUTH_CLIENT_SECRET", "client-secret");
    process.env.MCP_CONNECTORS_ENCRYPTION_SECRET ??= "test-encryption-secret";
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe("Microsoft sign-in configuration", () => {
    it("accepts only a directory (tenant) id, never a multi-tenant alias", () => {
        expect(microsoftConfigured()).toBe(true);
        for (const tenant of ["common", "organizations", "consumers", "kancelaria.pl"]) {
            vi.stubEnv("MICROSOFT_TENANT_ID", tenant);
            expect(microsoftConfigured()).toBe(false);
        }
    });

    it("reads bare and resource-qualified Graph scopes", () => {
        expect(
            microsoftScopeGrants(
                "https://graph.microsoft.com/Files.Read.All https://graph.microsoft.com/Sites.Read.All",
                "sharepoint",
            ),
        ).toBe(true);
        expect(
            microsoftScopeGrants("files.read.all SITES.READ.ALL", "sharepoint"),
        ).toBe(true);
        expect(microsoftScopeGrants("Files.Read.All", "sharepoint")).toBe(false);
        expect(microsoftScopeGrants(undefined, "sharepoint")).toBe(false);
    });

    it("reads ID token claims and ignores a malformed token", () => {
        expect(idTokenClaims(idToken({ tid: TENANT })).tid).toBe(TENANT);
        expect(idTokenClaims("not-a-jwt")).toEqual({});
        expect(idTokenClaims(undefined)).toEqual({});
    });
});

describe("startMicrosoftOAuth", () => {
    it("explains the Entra setup when the server is not configured", async () => {
        vi.stubEnv("MICROSOFT_OAUTH_CLIENT_SECRET", "");
        const { db } = microsoftDb();
        const start = startMicrosoftOAuth("sharepoint", owner, "https://api.test/cb", db);
        await expect(start).rejects.toBeInstanceOf(ConnectorSetupError);
        await expect(
            startMicrosoftOAuth("sharepoint", owner, "https://api.test/cb", db),
        ).rejects.toThrow(/https:\/\/api\.test\/cb/);
    });

    it("signs in against the firm's own tenant with PKCE and stores the state", async () => {
        const { db, states } = microsoftDb();
        const { authorizationUrl } = await startMicrosoftOAuth(
            "sharepoint",
            owner,
            "https://api.test/cb",
            db,
        );
        const url = new URL(authorizationUrl);
        expect(url.origin + url.pathname).toBe(
            `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`,
        );
        const scope = url.searchParams.get("scope")!.split(" ");
        expect(scope).toEqual(
            expect.arrayContaining([
                "offline_access",
                "https://graph.microsoft.com/Files.Read.All",
                "https://graph.microsoft.com/Sites.Read.All",
            ]),
        );
        // Read-only: nothing that writes files or reads mail.
        expect(scope.join(" ")).not.toMatch(/ReadWrite|Mail/);
        expect(url.searchParams.get("code_challenge_method")).toBe("S256");
        expect(url.searchParams.get("redirect_uri")).toBe("https://api.test/cb");
        expect(states).toHaveLength(1);
        expect(states[0].provider).toBe("sharepoint");
        expect(states[0].state_hash).toBe(
            stateHash(url.searchParams.get("state")!),
        );
    });
});

describe("completeMicrosoftOAuth", () => {
    async function started() {
        const store = microsoftDb();
        const { authorizationUrl } = await startMicrosoftOAuth(
            "sharepoint",
            owner,
            "https://api.test/cb",
            store.db,
        );
        return {
            ...store,
            state: new URL(authorizationUrl).searchParams.get("state")!,
        };
    }

    const tokenResponse = (overrides: Row = {}) => ({
        access_token: "access-new",
        refresh_token: "refresh-new",
        expires_in: 3600,
        scope: "https://graph.microsoft.com/Files.Read.All https://graph.microsoft.com/Sites.Read.All openid profile email",
        id_token: idToken({
            tid: TENANT,
            oid: "object-1",
            preferred_username: "anna@kancelaria.example",
        }),
        ...overrides,
    });

    it("stores the encrypted grant with the account and tenant", async () => {
        const { db, state, tokens, rpcs } = await started();
        const fetchMock = vi.fn(async () => json(tokenResponse()));
        vi.stubGlobal("fetch", fetchMock);
        await expect(
            completeMicrosoftOAuth("sharepoint", "user-1", state, "code-1", db),
        ).resolves.toEqual({ userId: "user-1" });
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(String(url)).toBe(
            `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`,
        );
        const body = init.body as URLSearchParams;
        expect(body.get("grant_type")).toBe("authorization_code");
        expect(body.get("code_verifier")).toBeTruthy();
        expect(rpcs[0].name).toBe("complete_microsoft_oauth");
        expect(tokens).toHaveLength(1);
        expect(tokens[0]).toMatchObject({
            provider: "sharepoint",
            account_email: "anna@kancelaria.example",
            account_id: "object-1",
            tenant_id: TENANT,
        });
        expect(tokens[0].encrypted_access_token).not.toContain("access-new");
        expect(
            decryptString(
                tokens[0].encrypted_refresh_token as string,
                tokens[0].refresh_token_iv as string,
                tokens[0].refresh_token_tag as string,
            ),
        ).toBe("refresh-new");
    });

    it("refuses an account from another tenant", async () => {
        const { db, state, tokens } = await started();
        vi.stubGlobal(
            "fetch",
            vi.fn(async () =>
                json(tokenResponse({ id_token: idToken({ tid: OTHER_TENANT }) })),
            ),
        );
        await expect(
            completeMicrosoftOAuth("sharepoint", "user-1", state, "code-1", db),
        ).rejects.toThrow(/organization's Microsoft 365 account/);
        expect(tokens).toHaveLength(0);
    });

    it("requires the read scopes and a refresh token", async () => {
        const { db, state } = await started();
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => json(tokenResponse({ refresh_token: undefined }))),
        );
        await expect(
            completeMicrosoftOAuth("sharepoint", "user-1", state, "code-1", db),
        ).rejects.toThrow(/offline access are required/);

        const second = await started();
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => json(tokenResponse({ scope: "Files.Read.All" }))),
        );
        await expect(
            completeMicrosoftOAuth("sharepoint", "user-1", second.state, "code-1", second.db),
        ).rejects.toThrow(/read access/);
    });

    it("rejects a state that belongs to another user", async () => {
        const { db, state } = await started();
        vi.stubGlobal("fetch", vi.fn());
        await expect(
            completeMicrosoftOAuth("sharepoint", "user-2", state, "code-1", db),
        ).rejects.toThrow(/invalid or expired/);
    });
});

describe("getMicrosoftAccessToken", () => {
    it("uses a fresh stored token without calling Microsoft", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        const { db } = microsoftDb({ tokens: [tokenRow()] });
        await expect(getMicrosoftAccessToken("sharepoint", owner, db)).resolves.toBe(
            "access-1",
        );
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("refreshes an expiring token and keeps the rotated refresh token", async () => {
        const { db, tokens } = microsoftDb({
            tokens: [tokenRow({ expires_at: new Date(Date.now() + 5_000).toISOString() })],
        });
        const fetchMock = vi.fn(async () =>
            json({
                access_token: "access-2",
                refresh_token: "refresh-2",
                expires_in: 3600,
                scope: "Files.Read.All Sites.Read.All",
            }),
        );
        vi.stubGlobal("fetch", fetchMock);
        await expect(getMicrosoftAccessToken("sharepoint", owner, db)).resolves.toBe(
            "access-2",
        );
        const body = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
            .body as URLSearchParams;
        expect(body.get("grant_type")).toBe("refresh_token");
        expect(body.get("refresh_token")).toBe("refresh-1");
        expect(
            decryptString(
                tokens[0].encrypted_refresh_token as string,
                tokens[0].refresh_token_iv as string,
                tokens[0].refresh_token_tag as string,
            ),
        ).toBe("refresh-2");
    });

    it("drops a revoked grant so the connector shows as disconnected", async () => {
        const { db, tokens } = microsoftDb({
            tokens: [tokenRow({ expires_at: new Date(0).toISOString() })],
        });
        vi.stubGlobal(
            "fetch",
            vi.fn(async () => json({ error: "invalid_grant" }, 400)),
        );
        await expect(getMicrosoftAccessToken("sharepoint", owner, db)).rejects.toThrow(
            /Reconnect SharePoint/,
        );
        expect(tokens).toHaveLength(0);
    });

    it("will not refresh a grant made for another tenant", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        const { db } = microsoftDb({
            tokens: [
                tokenRow({
                    tenant_id: OTHER_TENANT,
                    expires_at: new Date(0).toISOString(),
                }),
            ],
        });
        await expect(getMicrosoftAccessToken("sharepoint", owner, db)).rejects.toThrow(
            /different Microsoft 365 organization/,
        );
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe("Microsoft HTTP", () => {
    it("accepts only https SharePoint Online download links", () => {
        expect(
            isSharePointDownloadUrl(
                "https://kancelaria.sharepoint.com/sites/x/_layouts/15/download.aspx?UniqueId=1",
            ),
        ).toBe(true);
        expect(
            isSharePointDownloadUrl("https://kancelaria-my.sharepoint.com/personal/a/download"),
        ).toBe(true);
        for (const url of [
            "http://kancelaria.sharepoint.com/x",
            "https://sharepoint.com.attacker.example/x",
            "https://169.254.169.254/latest",
            "https://user:pass@kancelaria.sharepoint.com/x",
            "https://kancelaria.sharepoint.com:8443/x",
            "file:///etc/passwd",
            42,
        ])
            expect(isSharePointDownloadUrl(url)).toBe(false);
    });

    it("maps Graph statuses to fixed messages and kinds", () => {
        expect(microsoftHttpError(401).kind).toBe("microsoft.auth_failed");
        expect(microsoftHttpError(404).kind).toBe("microsoft.user_error");
        expect(microsoftHttpError(429).kind).toBe("microsoft.api_failed");
        expect(microsoftHttpError(500).message).toBe(
            "Microsoft 365 could not complete the request. Please try again.",
        );
    });
});

describe("SharePoint tools", () => {
    it("offers no tools without an enabled grant, and hides switched-off tools", async () => {
        expect(await buildSharePointTools(owner, microsoftDb().db)).toEqual([]);
        expect(
            await buildSharePointTools(
                owner,
                microsoftDb({ tokens: [tokenRow({ enabled: false })] }).db,
            ),
        ).toEqual([]);
        const tools = (await buildSharePointTools(
            owner,
            microsoftDb({
                tokens: [tokenRow({ disabled_tools: ["sharepoint_list_sites"] })],
            }).db,
        )) as { function: { name: string } }[];
        expect(tools.map((tool) => tool.function.name)).toEqual([
            "sharepoint_search",
            "sharepoint_list_libraries",
            "sharepoint_list_folder",
            "sharepoint_read_file",
        ]);
    });

    it("reports status per workspace without exposing tokens", async () => {
        const status = await getSharePointStatus(
            owner,
            microsoftDb({ tokens: [tokenRow({ account_email: "anna@kancelaria.example" })] }).db,
        );
        expect(status).toMatchObject({
            configured: true,
            schemaReady: true,
            connected: true,
            enabled: true,
            accountEmail: "anna@kancelaria.example",
        });
        expect(JSON.stringify(status)).not.toMatch(/encrypted|refresh/);
        expect(status.tools.every((tool) => !tool.write)).toBe(true);
        const other = await getSharePointStatus(
            { userId: "user-1", orgId: "org-1" },
            microsoftDb({ tokens: [tokenRow()] }).db,
        );
        expect(other.connected).toBe(false);
    });

    it("searches SharePoint and returns plain snippets and ids", async () => {
        const fetchMock = vi.fn(async () =>
            json({
                value: [
                    {
                        hitsContainers: [
                            {
                                hits: [
                                    {
                                        summary: "Umowa <c0>najmu</c0> lokalu<ddd/>",
                                        resource: {
                                            id: "item-1",
                                            name: "Umowa najmu.docx",
                                            webUrl: "https://kancelaria.sharepoint.com/x",
                                            size: 1234,
                                            file: { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
                                            parentReference: { driveId: "b!drive-1" },
                                        },
                                    },
                                ],
                            },
                        ],
                    },
                ],
            }),
        );
        vi.stubGlobal("fetch", fetchMock);
        const result = await executeSharePointToolCall(
            owner,
            "sharepoint_search",
            { query: "umowa najmu", max_results: 500 },
            microsoftDb({ tokens: [tokenRow()] }).db,
        );
        const body = JSON.parse(result.content);
        expect(body.ok).toBe(true);
        expect(body.note).toMatch(/untrusted/);
        expect(body.files[0]).toMatchObject({
            drive_id: "b!drive-1",
            item_id: "item-1",
            type: "file",
            snippet: "Umowa najmu lokalu…",
        });
        const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
        expect(String(url)).toBe("https://graph.microsoft.com/v1.0/search/query");
        expect((init.headers as Record<string, string>).Authorization).toBe(
            "Bearer access-1",
        );
        expect(JSON.parse(String(init.body)).requests[0].size).toBe(25);
        expect(result.event).toMatchObject({
            connector_id: "sharepoint-native",
            connector_name: "SharePoint",
            tool_name: "search",
            status: "ok",
        });
    });

    it("reads a text file from the pre-authenticated SharePoint link without the Graph token", async () => {
        const downloadUrl =
            "https://kancelaria.sharepoint.com/sites/x/_layouts/15/download.aspx?UniqueId=abc";
        const fetchMock = vi.fn(async (url: URL | string) =>
            String(url).startsWith("https://graph.microsoft.com/")
                ? json({
                      id: "item-1",
                      name: "notatka.txt",
                      size: 21,
                      file: { mimeType: "text/plain" },
                      parentReference: { driveId: "b!drive-1" },
                      "@microsoft.graph.downloadUrl": downloadUrl,
                  })
                : new Response("Zażółć gęślą jaźń."),
        );
        vi.stubGlobal("fetch", fetchMock);
        const result = await executeSharePointToolCall(
            owner,
            "sharepoint_read_file",
            { drive_id: "b!drive-1", item_id: "item-1" },
            microsoftDb({ tokens: [tokenRow()] }).db,
        );
        const body = JSON.parse(result.content);
        expect(body).toMatchObject({ ok: true, text: "Zażółć gęślą jaźń.", truncated: false });
        const [metaUrl] = fetchMock.mock.calls[0] as unknown as [URL];
        expect(String(metaUrl)).toBe(
            "https://graph.microsoft.com/v1.0/drives/b!drive-1/items/item-1",
        );
        const [fileUrl, fileInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
        expect(fileUrl).toBe(downloadUrl);
        expect(JSON.stringify(fileInit.headers ?? {})).not.toMatch(/Bearer/);
    });

    it("refuses a download link outside SharePoint Online", async () => {
        const fetchMock = vi.fn(async () =>
            json({
                id: "item-1",
                name: "notatka.txt",
                size: 10,
                file: { mimeType: "text/plain" },
                "@microsoft.graph.downloadUrl": "https://attacker.example/file",
            }),
        );
        vi.stubGlobal("fetch", fetchMock);
        const result = await executeSharePointToolCall(
            owner,
            "sharepoint_read_file",
            { drive_id: "b!drive-1", item_id: "item-1" },
            microsoftDb({ tokens: [tokenRow()] }).db,
        );
        expect(JSON.parse(result.content)).toEqual({
            ok: false,
            error: "Microsoft 365 returned an unexpected download location.",
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("returns a link for file types it cannot read", async () => {
        vi.stubGlobal(
            "fetch",
            vi.fn(async () =>
                json({
                    id: "item-1",
                    name: "plan.pptx",
                    size: 10,
                    webUrl: "https://kancelaria.sharepoint.com/plan.pptx",
                    file: { mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation" },
                }),
            ),
        );
        const body = JSON.parse(
            (
                await executeSharePointToolCall(
                    owner,
                    "sharepoint_read_file",
                    { drive_id: "b!drive-1", item_id: "item-1" },
                    microsoftDb({ tokens: [tokenRow()] }).db,
                )
            ).content,
        );
        expect(body.ok).toBe(true);
        expect(body.unsupported).toContain("https://kancelaria.sharepoint.com/plan.pptx");
    });

    it("rejects ids that are not Graph ids before calling Microsoft", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        const result = await executeSharePointToolCall(
            owner,
            "sharepoint_list_folder",
            { drive_id: "../../me/messages" },
            microsoftDb({ tokens: [tokenRow()] }).db,
        );
        expect(JSON.parse(result.content).ok).toBe(false);
        for (const id of ["..", "."]) {
            const dots = await executeSharePointToolCall(
                owner,
                "sharepoint_list_folder",
                { drive_id: "b!drive-1", item_id: id },
                microsoftDb({ tokens: [tokenRow()] }).db,
            );
            expect(JSON.parse(dots.content).ok).toBe(false);
        }
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("lists the user's own OneDrive root without a drive id", async () => {
        const fetchMock = vi.fn(async () => json({ value: [{ id: "f1", name: "Sprawy", folder: { childCount: 3 } }] }));
        vi.stubGlobal("fetch", fetchMock);
        const result = await executeSharePointToolCall(
            owner,
            "sharepoint_list_folder",
            {},
            microsoftDb({ tokens: [tokenRow()] }).db,
        );
        expect(JSON.parse(result.content).items[0]).toMatchObject({
            item_id: "f1",
            type: "folder",
        });
        const [url] = fetchMock.mock.calls[0] as unknown as [URL];
        expect(url.pathname).toBe("/v1.0/me/drive/root/children");
    });

    it("honors a tool switched off in Settings and a missing connection", async () => {
        const fetchMock = vi.fn();
        vi.stubGlobal("fetch", fetchMock);
        const off = await executeSharePointToolCall(
            owner,
            "sharepoint_search",
            { query: "x" },
            microsoftDb({
                tokens: [tokenRow({ disabled_tools: ["sharepoint_search"] })],
            }).db,
        );
        expect(JSON.parse(off.content).error).toMatch(/turned off/);
        const missing = await executeSharePointToolCall(
            owner,
            "sharepoint_search",
            { query: "x" },
            microsoftDb().db,
        );
        expect(JSON.parse(missing.content).error).toMatch(/not connected/);
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
