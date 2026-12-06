import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import request from "supertest";
import type { Response } from "express";

const mocks = vi.hoisted(() => ({
  auth: true,
  start: vi.fn(),
  complete: vi.fn(),
  cancel: vi.fn(),
  disconnect: vi.fn(),
  settings: vi.fn(),
  tool: vi.fn(),
  status: vi.fn(),
  db: {} as unknown,
}));
vi.mock("../../lib/supabase", () => ({ createServerSupabase: () => mocks.db }));
vi.mock("../../middleware/auth", () => ({
  requireAuth: (_r: unknown, res: Response, next: () => void) => {
    if (!mocks.auth) return void res.status(401).end();
    res.locals.userId = "owner";
    next();
  },
  requireMfaIfEnrolled: (_r: unknown, _res: Response, next: () => void) =>
    next(),
}));
vi.mock("../../lib/integrations/microsoftAuth", async (original) => ({
  ...(await original<typeof import("../../lib/integrations/microsoftAuth")>()),
  startMicrosoftOAuth: mocks.start,
  completeMicrosoftOAuth: mocks.complete,
  cancelMicrosoftOAuth: mocks.cancel,
  disconnectMicrosoft: mocks.disconnect,
  updateMicrosoftSettings: mocks.settings,
  setMicrosoftToolEnabled: mocks.tool,
}));
vi.mock("../../lib/integrations/sharepoint", async (original) => ({
  ...(await original<typeof import("../../lib/integrations/sharepoint")>()),
  getSharePointStatus: mocks.status,
}));

import { app } from "../../app";
import { ConnectorSetupError } from "../../lib/mcp/errors";
import { MicrosoftUserError } from "../../lib/integrations/microsoftHttp";

const PERSONAL = { userId: "owner", orgId: null };
const CALLBACK =
  "http://localhost:3000/api/user/integrations/sharepoint/oauth/callback";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.db = {};
  mocks.auth = true;
  vi.stubEnv("API_PUBLIC_URL", "http://localhost:3000/api");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("SharePoint routes", () => {
  it("returns the status with the redirect URI to register in Entra ID", async () => {
    mocks.status.mockResolvedValue({ configured: false, connected: false });
    const res = await request(app).get("/user/integrations/sharepoint");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      configured: false,
      connected: false,
      redirectUri: CALLBACK,
    });
    expect(mocks.status).toHaveBeenCalledWith(PERSONAL, {});
  });

  it("starts sign-in for the authenticated user and the fixed callback", async () => {
    mocks.start.mockResolvedValue({
      authorizationUrl: "https://login.microsoftonline.com/t/oauth2/v2.0/authorize",
    });
    const res = await request(app)
      .post("/user/integrations/sharepoint/oauth/start")
      .send({ scope: "Mail.Read", redirectUri: "https://attacker.test" });
    expect(res.status).toBe(200);
    expect(mocks.start).toHaveBeenCalledWith("sharepoint", PERSONAL, CALLBACK, {});
  });

  it("passes only repo-authored setup instructions to the browser", async () => {
    mocks.start.mockRejectedValueOnce(new ConnectorSetupError("Set MICROSOFT_TENANT_ID."));
    const setup = await request(app).post("/user/integrations/sharepoint/oauth/start");
    expect(setup.status).toBe(400);
    expect(setup.body).toEqual({
      code: "connector_setup_required",
      detail: "Set MICROSOFT_TENANT_ID.",
    });
    mocks.start.mockRejectedValueOnce(new Error("relation does not exist: secret detail"));
    const other = await request(app).post("/user/integrations/sharepoint/oauth/start");
    expect(other.status).toBe(400);
    expect(other.text).not.toContain("secret detail");
  });

  it("relays the callback to the fixed frontend and requires a session to finish", async () => {
    vi.stubEnv("FRONTEND_URL", "https://app.mike.test");
    mocks.auth = false;
    const relay = await request(app)
      .get("/user/integrations/sharepoint/oauth/callback")
      .query({ state: "s", code: "c", session_state: "x" })
      .set("Host", "attacker.test");
    expect(relay.status).toBe(303);
    expect(relay.headers.location).toBe(
      "https://app.mike.test/api/user/integrations/sharepoint/oauth/finish?state=s&code=c",
    );
    expect(relay.headers["cache-control"]).toBe("no-store");
    expect(
      (await request(app).get("/user/integrations/sharepoint/oauth/finish?state=s&code=c"))
        .status,
    ).toBe(401);
    expect(mocks.complete).not.toHaveBeenCalled();
  });

  it("completes for the session's user and shows a tenant refusal to them", async () => {
    mocks.complete.mockResolvedValueOnce({ userId: "owner" });
    const ok = await request(app).get(
      "/user/integrations/sharepoint/oauth/finish?state=s&code=c",
    );
    expect(ok.status).toBe(200);
    expect(ok.text).toContain('"connectorId":"sharepoint"');
    expect(mocks.complete).toHaveBeenCalledWith("sharepoint", "owner", "s", "c", {});

    mocks.complete.mockRejectedValueOnce(
      new MicrosoftUserError("Sign in with your organization's Microsoft 365 account to connect SharePoint."),
    );
    const refused = await request(app).get(
      "/user/integrations/sharepoint/oauth/finish?state=s&code=c",
    );
    expect(refused.status).toBe(400);
    expect(refused.text).toContain("organization");

    const denied = await request(app).get(
      "/user/integrations/sharepoint/oauth/finish?error=access_denied&error_description=AADSTS65001",
    );
    expect(denied.status).toBe(400);
    expect(denied.text).not.toContain("AADSTS");
  });

  it("validates settings and tool names before touching the grant", async () => {
    expect(
      (await request(app).patch("/user/integrations/sharepoint").send({ enabled: "no" })).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .patch("/user/integrations/sharepoint/tools/gmail_send")
          .send({ enabled: false })
      ).status,
    ).toBe(404);
    expect(mocks.settings).not.toHaveBeenCalled();
    expect(mocks.tool).not.toHaveBeenCalled();

    mocks.status.mockResolvedValue({ connected: true, enabled: false });
    const saved = await request(app)
      .patch("/user/integrations/sharepoint")
      .send({ enabled: false, readOnly: false });
    expect(saved.status).toBe(200);
    expect(mocks.settings).toHaveBeenCalledWith("sharepoint", PERSONAL, { enabled: false }, {});
    const tool = await request(app)
      .patch("/user/integrations/sharepoint/tools/sharepoint_read_file")
      .send({ enabled: false });
    expect(tool.status).toBe(200);
    expect(mocks.tool).toHaveBeenCalledWith(
      "sharepoint",
      PERSONAL,
      "sharepoint_read_file",
      false,
      {},
    );
  });

  it("cancels only a well-formed pending attempt and disconnects", async () => {
    expect(
      (await request(app).post("/user/integrations/sharepoint/oauth/cancel").send({ state: "../x" }))
        .status,
    ).toBe(400);
    const state = "a".repeat(32);
    expect(
      (await request(app).post("/user/integrations/sharepoint/oauth/cancel").send({ state })).status,
    ).toBe(204);
    expect(mocks.cancel).toHaveBeenCalledWith("sharepoint", PERSONAL, state, {});
    expect((await request(app).delete("/user/integrations/sharepoint")).status).toBe(204);
    expect(mocks.disconnect).toHaveBeenCalledWith("sharepoint", PERSONAL, {});
  });
});
