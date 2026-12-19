// The tools as the page registers them, on the real health store:
// expiry and sign-in switches must never let one session's data out
// under another (synthetic data only).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { authFingerprint, useHealthStore } from "@/stores/health";
import { createGuardedHealthWebMcpTools, registerHealthWebMcpTools } from "@/webmcpTools";
import { SESSION_CHANGED_ERROR, SESSION_EXPIRED_ERROR } from "@/webmcp";

const payloadA = { body_composition: [{ date: "2026-07-25", measurement_type: "TANITA", weight_kg: 71.1 }] };
const payloadB = { body_composition: [{ date: "2026-07-26", measurement_type: "TANITA", weight_kg: 62.2 }] };
const okResponse = (json) => ({ ok: true, json: async () => json });
const saveSessionExpiry = (token, expiresAt) =>
  localStorage.setItem(
    "health-session-expires-at",
    JSON.stringify({ owner: authFingerprint(`session:${token}`), expiresAt }),
  );
const uiStore = { privateMode: false, privacySuspended: false };

function bodyTool(store) {
  return createGuardedHealthWebMcpTools(store, uiStore).find((tool) => tool.name === "list_body_composition");
}

describe("guarded health WebMCP tools on the real store", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("location", { hash: "" });
  });

  it("returns an error once the share link expires, with the token unchanged", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.UTC(2026, 11, 19, 10, 0));
      vi.stubGlobal("location", { hash: "#share=share-A" });
      vi.stubGlobal("fetch", vi.fn(async () => okResponse({ ...payloadA, _share: { expires_at: "2026-12-19T11:00:00.000Z" } })));
      const store = useHealthStore();
      const tool = bodyTool(store);
      expect((await tool.execute({})).measurements[0].weightKg).toBe(71.1);
      vi.setSystemTime(Date.UTC(2026, 11, 19, 11, 0, 1));
      expect(await tool.execute({})).toEqual({ error: SESSION_EXPIRED_ERROR });
      // The screen's data is gone too (it shows the expired-link page).
      expect(store.data).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("returns an error when the owner session expires during the call", async () => {
    localStorage.setItem("health-session-token", "session-A");
    saveSessionExpiry("session-A", "2099-01-01T00:00:00.000Z");
    let release;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { release = () => resolve(okResponse(payloadA)); })));
    const store = useHealthStore();
    const pending = bodyTool(store).execute({});
    saveSessionExpiry("session-A", "2026-01-01T00:00:00.000Z");
    release();
    // The store notices the expiry right before committing, so nothing
    // is committed and the sign-in ends; the guard then refuses.
    expect(await pending).toEqual({ error: SESSION_CHANGED_ERROR });
    expect(store.data).toBeNull();
    expect(store.error).toBe("AUTH 401: session expired or invalid");
    expect(localStorage.getItem("health-session-token")).toBeNull();
    expect(sessionStorage.getItem("health-payload-cache-v1")).toBeNull();
  });

  it("does not hand out the old account's data after a switch", async () => {
    localStorage.setItem("health-session-token", "session-A");
    const fetchMock = vi.fn(async (url) => {
      if (url.includes("action=exchange_session")) return okResponse({ session_token: "session-B" });
      return okResponse(url.includes("session-B") ? payloadB : payloadA);
    });
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    const tool = bodyTool(store);
    expect((await tool.execute({})).measurements[0].weightKg).toBe(71.1);
    await store.exchangeSession("google-id-token-B");
    expect((await tool.execute({})).measurements[0].weightKg).toBe(62.2);
  });

  it("does not hand out the old account's data after a switch in another tab", async () => {
    localStorage.setItem("health-session-token", "session-A");
    vi.stubGlobal("fetch", vi.fn(async (url) => okResponse(url.includes("session-B") ? payloadB : payloadA)));
    const store = useHealthStore();
    const tool = bodyTool(store);
    expect((await tool.execute({})).measurements[0].weightKg).toBe(71.1);
    localStorage.setItem("health-session-token", "session-B");
    expect((await tool.execute({})).measurements[0].weightKg).toBe(62.2);
  });

  it("drops a call that was in flight across sign-out", async () => {
    localStorage.setItem("health-session-token", "session-A");
    let release;
    vi.stubGlobal("fetch", vi.fn((url) => {
      if (url.includes("action=revoke_session")) return Promise.resolve(okResponse({ revoked: true }));
      return new Promise((resolve) => { release = () => resolve(okResponse(payloadA)); });
    }));
    const store = useHealthStore();
    const pending = bodyTool(store).execute({});
    await store.revokeSession();
    release();
    expect(await pending).toEqual({ error: SESSION_CHANGED_ERROR });
    expect(store.data).toBeNull();
  });

  it("answers an owner session with unknown expiry only from a fresh request", async () => {
    // A login saved before the expiry was kept: token, no expiry.
    localStorage.setItem("health-session-token", "session-A");
    const fetchMock = vi.fn(async () => okResponse(payloadA));
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    await store.fetchHealth();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The API now holds newer data; the loaded copy must not be used.
    fetchMock.mockImplementation(async () => okResponse(payloadB));
    const result = await bodyTool(store).execute({});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining("session_token=session-A"));
    expect(result.measurements[0].weightKg).toBe(62.2);
  });

  it("returns an error and ends the session when the API refuses an unknown-expiry session", async () => {
    localStorage.setItem("health-session-token", "session-A");
    vi.stubGlobal("fetch", vi.fn(async () => okResponse(payloadA)));
    const store = useHealthStore();
    await store.fetchHealth();
    expect(store.data).not.toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ status: 401, error: "session expired or invalid" })));
    const result = await bodyTool(store).execute({});
    expect(result.error).toBeTruthy();
    expect(result.measurements).toBeUndefined();
    expect(store.data).toBeNull();
    expect(localStorage.getItem("health-session-token")).toBeNull();
    // Later calls refuse too, without the loaded data.
    expect(await bodyTool(store).execute({})).toEqual({ error: SESSION_CHANGED_ERROR });
  });

  it("answers a share link with unknown expiry only from a fresh request", async () => {
    sessionStorage.setItem("health-share-token", "share-A");
    const fetchMock = vi.fn(async () => okResponse(payloadA));
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    await store.fetchHealth();
    fetchMock.mockImplementation(async () => okResponse({ status: 401, error: "share session expired or invalid" }));
    const result = await bodyTool(store).execute({});
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.error).toBeTruthy();
    expect(store.data).toBeNull();
  });

  it("keeps a restored session's expiry: an expired restored session returns an error without asking", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ session_token: "session-A", expires_at: "2026-12-19T11:00:00.000Z" })));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.UTC(2026, 11, 19, 10, 0));
      await useHealthStore().exchangeSession("google-id-token");
      // Reload later, after the saved expiry.
      setActivePinia(createPinia());
      vi.setSystemTime(Date.UTC(2026, 11, 19, 12, 0));
      const fetchMock = vi.fn(async () => okResponse(payloadA));
      vi.stubGlobal("fetch", fetchMock);
      const store = useHealthStore();
      expect(store.isAuthExpiryKnown()).toBe(true);
      expect(await bodyTool(store).execute({})).toEqual({ error: SESSION_EXPIRED_ERROR });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(localStorage.getItem("health-session-token")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers a restored session with a known, valid expiry from the loaded data", async () => {
    localStorage.setItem("health-session-token", "session-A");
    saveSessionExpiry("session-A", "2099-01-01T00:00:00.000Z");
    const fetchMock = vi.fn(async () => okResponse(payloadA));
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    expect((await bodyTool(store).execute({})).measurements[0].weightKg).toBe(71.1);
    expect((await bodyTool(store).execute({})).measurements[0].weightKg).toBe(71.1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns an error when a share link expires between the fetch and the commit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.UTC(2026, 11, 19, 10, 0));
      sessionStorage.setItem("health-share-token", "share-A");
      let release;
      vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { release = resolve; })));
      const store = useHealthStore();
      const pending = bodyTool(store).execute({});
      vi.setSystemTime(Date.UTC(2026, 11, 19, 11, 0, 1));
      release(okResponse({ ...payloadA, _share: { expires_at: "2026-12-19T11:00:00.000Z" } }));
      const result = await pending;
      expect(result.error).toBeTruthy();
      expect(result.measurements).toBeUndefined();
      expect(store.data).toBeNull();
      expect(sessionStorage.getItem("health-payload-cache-v1")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("registers the guarded tools", () => {
    const registerTool = vi.fn();
    const controller = registerHealthWebMcpTools(useHealthStore(), uiStore, {
      scope: { document: { modelContext: { registerTool } } },
    });
    expect(registerTool).toHaveBeenCalledTimes(4);
    controller.abort();
  });
});
