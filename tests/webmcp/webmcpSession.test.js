// The tools as the page registers them, on the real health store:
// expiry and sign-in switches must never let one session's data out
// under another (synthetic data only).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { useHealthStore } from "@/stores/health";
import { createGuardedHealthWebMcpTools, registerHealthWebMcpTools } from "@/webmcpTools";
import { SESSION_CHANGED_ERROR, SESSION_EXPIRED_ERROR } from "@/webmcp";

const payloadA = { body_composition: [{ date: "2026-07-25", measurement_type: "TANITA", weight_kg: 71.1 }] };
const payloadB = { body_composition: [{ date: "2026-07-26", measurement_type: "TANITA", weight_kg: 62.2 }] };
const okResponse = (json) => ({ ok: true, json: async () => json });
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
    localStorage.setItem("health-session-expires-at", "2099-01-01T00:00:00.000Z");
    let release;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { release = () => resolve(okResponse(payloadA)); })));
    const store = useHealthStore();
    const pending = bodyTool(store).execute({});
    localStorage.setItem("health-session-expires-at", "2026-01-01T00:00:00.000Z");
    release();
    expect(await pending).toEqual({ error: SESSION_EXPIRED_ERROR });
    expect(store.data).toBeNull();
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

  it("registers the guarded tools", () => {
    const registerTool = vi.fn();
    const controller = registerHealthWebMcpTools(useHealthStore(), uiStore, {
      scope: { document: { modelContext: { registerTool } } },
    });
    expect(registerTool).toHaveBeenCalledTimes(4);
    controller.abort();
  });
});
