// The owner-only write tools (share link issue / revoke) as the page
// registers them, on the real health store: they never act for a
// share-link viewer, a signed-out page, an ended, switched or expired
// sign-in, or in hide-numbers mode, and never return the link itself
// (synthetic data and mocked network only).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import {
  OWNER_ONLY_ERROR,
  SIGN_IN_CHANGED_ERROR,
  authFingerprint,
  useHealthStore,
} from "@/stores/health";
import { createGuardedHealthWebMcpTools } from "@/webmcpTools";
import { createHealthWebMcpWriteTools } from "@/webmcpWriteTools";
import { HIDDEN_ERROR, SESSION_CHANGED_ERROR, SESSION_EXPIRED_ERROR } from "@/webmcp";

const okResponse = (json) => ({ ok: true, json: async () => json });
const FUTURE = "2099-01-01T00:00:00.000Z";
const PAST = "2026-01-01T00:00:00.000Z";
const SHARE_SECRET = "share-secret-token";

const saveSessionExpiry = (token, expiresAt) =>
  localStorage.setItem(
    "health-session-expires-at",
    JSON.stringify({ owner: authFingerprint(`session:${token}`), expiresAt }),
  );

function signInOwner(store, token = "session-A", expiresAt = FUTURE) {
  localStorage.setItem("health-session-token", token);
  if (expiresAt) saveSessionExpiry(token, expiresAt);
  store.hasSession = true;
  store.shareMode = false;
}

/** A fetch whose answers are released one by one by the test. */
function heldFetch() {
  const releases = [];
  const fetchMock = vi.fn(
    () =>
      new Promise((resolve) => {
        releases.push((json) => resolve(okResponse(json)));
      }),
  );
  return { fetchMock, release: (json) => releases.shift()(json) };
}

const flush = async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

describe("health WebMCP write tools", () => {
  let ui;
  let store;
  let tools;

  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("location", { hash: "" });
    ui = { privateMode: false, privacySuspended: false };
    store = useHealthStore();
    tools = new Map(createGuardedHealthWebMcpTools(store, ui).map((tool) => [tool.name, tool]));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const issue = () => tools.get("issue_share_link").execute({});
  const revoke = () => tools.get("revoke_share_link").execute({});

  it("marks both tools as writes that cannot be undone", () => {
    for (const tool of createHealthWebMcpWriteTools(store)) {
      expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: true });
      expect(tool.description).toMatch(/cannot be undone/);
    }
  });

  it("does nothing when not signed in", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await issue()).toEqual({ error: SESSION_CHANGED_ERROR });
    expect(await revoke()).toEqual({ error: SESSION_CHANGED_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing for a share-link viewer", async () => {
    sessionStorage.setItem("health-share-token", "viewer-link");
    store.shareMode = true;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await issue()).toEqual({ error: OWNER_ONLY_ERROR });
    expect(await revoke()).toEqual({ error: OWNER_ONLY_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does nothing when the page still looks owned but only a share link is saved", async () => {
    sessionStorage.setItem("health-share-token", "viewer-link");
    store.hasSession = true;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await issue()).toEqual({ error: OWNER_ONLY_ERROR });
    expect(await revoke()).toEqual({ error: OWNER_ONLY_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stays silent in hide-numbers mode", async () => {
    signInOwner(store);
    ui.privateMode = true;
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await issue()).toEqual({ error: HIDDEN_ERROR });
    expect(await revoke()).toEqual({ error: HIDDEN_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not answer when hide-numbers mode is turned on during the call", async () => {
    signInOwner(store);
    const { fetchMock, release } = heldFetch();
    vi.stubGlobal("fetch", fetchMock);
    const pending = issue();
    ui.privateMode = true;
    release({ share_token: SHARE_SECRET, expires_at: FUTURE });
    expect(await pending).toEqual({ error: HIDDEN_ERROR });
  });

  it("issues a link as the owner, shows it on the card and never returns it", async () => {
    signInOwner(store);
    const fetchMock = vi.fn(async () => okResponse({ share_token: SHARE_SECRET, expires_at: FUTURE }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await issue();
    expect(result).toMatchObject({ ok: true, expiresAt: FUTURE });
    expect(JSON.stringify(result)).not.toContain(SHARE_SECRET);
    expect(JSON.stringify(result)).not.toContain("session-A");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain("action=issue_share&session_token=session-A");
    // The screen's card shows the new link, as after its own button.
    expect(store.issuedShare).toEqual({ token: SHARE_SECRET, expiresAt: FUTURE });
  });

  it("answers null when the API gives no expiry", async () => {
    signInOwner(store);
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ share_token: SHARE_SECRET })));
    expect((await issue()).expiresAt).toBeNull();
  });

  it("turns the link off as the owner and clears the card", async () => {
    signInOwner(store);
    store.issuedShare = { token: SHARE_SECRET, expiresAt: FUTURE };
    const fetchMock = vi.fn(async () => okResponse({ revoked: true }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await revoke()).toEqual({ ok: true, revoked: true });
    expect(fetchMock.mock.calls[0][0]).toContain("action=revoke_share&session_token=session-A");
    expect(store.issuedShare).toBeNull();
  });

  it("sends nothing once the session's saved expiry has passed", async () => {
    signInOwner(store, "session-A", PAST);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await issue()).toEqual({ error: SESSION_EXPIRED_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem("health-session-token")).toBeNull();
  });

  it("lets the API decide when the session's expiry is unknown, and ends a refused session", async () => {
    signInOwner(store, "session-A", "");
    const fetchMock = vi.fn(async () => okResponse({ status: 401, error: "session expired or invalid" }));
    vi.stubGlobal("fetch", fetchMock);
    // The refusal ends the sign-in, so the guard answers that it ended.
    expect(await issue()).toEqual({ error: SESSION_CHANGED_ERROR });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.issuedShare).toBeNull();
    expect(localStorage.getItem("health-session-token")).toBeNull();
  });

  it("does not keep or return a link when the owner signs out during the request", async () => {
    signInOwner(store);
    const { fetchMock, release } = heldFetch();
    vi.stubGlobal("fetch", fetchMock);
    const pending = issue();
    const signingOut = store.revokeSession();
    release({ share_token: SHARE_SECRET, expires_at: FUTURE });
    release({ ok: true });
    await signingOut;
    expect(await pending).toEqual({ error: SESSION_CHANGED_ERROR });
    expect(store.issuedShare).toBeNull();
  });

  it("does not put the link on another account's card after a switch during the request", async () => {
    signInOwner(store, "session-A");
    const { fetchMock, release } = heldFetch();
    vi.stubGlobal("fetch", fetchMock);
    const pending = issue();
    store.endSession();
    signInOwner(store, "session-B");
    release({ share_token: SHARE_SECRET, expires_at: FUTURE });
    expect(await pending).toEqual({ error: SESSION_CHANGED_ERROR });
    expect(store.issuedShare).toBeNull();
  });

  it("does not touch another account's card when a revoke lands after a switch", async () => {
    signInOwner(store, "session-A");
    const { fetchMock, release } = heldFetch();
    vi.stubGlobal("fetch", fetchMock);
    const pending = revoke();
    store.endSession();
    signInOwner(store, "session-B");
    store.issuedShare = { token: "link-of-B", expiresAt: FUTURE };
    release({ revoked: true });
    expect(await pending).toEqual({ error: SESSION_CHANGED_ERROR });
    expect(store.issuedShare).toEqual({ token: "link-of-B", expiresAt: FUTURE });
  });

  it("does not keep a link when the session expires during the request", async () => {
    signInOwner(store);
    const { fetchMock, release } = heldFetch();
    vi.stubGlobal("fetch", fetchMock);
    const pending = issue();
    saveSessionExpiry("session-A", PAST);
    release({ share_token: SHARE_SECRET, expires_at: FUTURE });
    expect(await pending).toEqual({ error: SESSION_CHANGED_ERROR });
    expect(store.issuedShare).toBeNull();
    expect(localStorage.getItem("health-session-token")).toBeNull();
  });

  it("does not clear the card when the session expires during a revoke", async () => {
    signInOwner(store);
    const { fetchMock, release } = heldFetch();
    vi.stubGlobal("fetch", fetchMock);
    const pending = revoke();
    saveSessionExpiry("session-A", PAST);
    release({ revoked: true });
    expect(await pending).toEqual({ error: SESSION_CHANGED_ERROR });
    expect(localStorage.getItem("health-session-token")).toBeNull();
  });

  it("reports an HTTP failure", async () => {
    signInOwner(store);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    expect(await issue()).toEqual({ error: "Could not issue the share link: HTTP 500" });
    expect(await revoke()).toEqual({ error: "Could not turn off the share link: HTTP 500" });
  });

  it("reports a failure without a message", async () => {
    signInOwner(store);
    vi.spyOn(store, "issueShare").mockRejectedValue(undefined);
    expect(await issue()).toEqual({ error: "Could not issue the share link: request failed" });
  });
});

describe("health store: owner check right before a tool's share request", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("location", { hash: "" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends nothing when the sign-in is not the one the tool started under", async () => {
    const store = useHealthStore();
    signInOwner(store, "session-A");
    const startedUnder = store.webMcpSessionKey();
    store.endSession();
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(store.issueShare({ expectSessionKey: startedUnder })).rejects.toThrow(SIGN_IN_CHANGED_ERROR);
    await expect(store.revokeShare({ expectSessionKey: startedUnder })).rejects.toThrow(SIGN_IN_CHANGED_ERROR);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing when the sign-in has expired", async () => {
    const store = useHealthStore();
    signInOwner(store, "session-A", PAST);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(store.issueShare({ expectSessionKey: "any" })).rejects.toThrow("AUTH 401: session expired or invalid");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing for a share link", async () => {
    const store = useHealthStore();
    sessionStorage.setItem("health-share-token", "viewer-link");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await expect(store.revokeShare({ expectSessionKey: store.webMcpSessionKey() })).rejects.toThrow(OWNER_ONLY_ERROR);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not clear the card when a revoke lands after the sign-in ended", async () => {
    const store = useHealthStore();
    signInOwner(store, "session-A");
    const { fetchMock, release } = heldFetch();
    vi.stubGlobal("fetch", fetchMock);
    const pending = store.revokeShare();
    store.endSession();
    store.issuedShare = { token: "later", expiresAt: FUTURE };
    release({ revoked: true });
    await expect(pending).rejects.toThrow(SIGN_IN_CHANGED_ERROR);
    expect(store.issuedShare).toEqual({ token: "later", expiresAt: FUTURE });
    await flush();
  });
});
