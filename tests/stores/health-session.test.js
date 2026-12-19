import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { HEALTH_API_URL, authFingerprint, isPast, useHealthStore } from "../../src/stores/health";

// Synthetic payloads for two different sign-ins.
const payloadA = {
  body_composition: [{ date: "2026-07-25", measurement_type: "TANITA", weight_kg: 71.1 }],
};
const payloadB = {
  body_composition: [{ date: "2026-07-26", measurement_type: "TANITA", weight_kg: 62.2 }],
};

const okResponse = (json) => ({ ok: true, json: async () => json });

/** A fetch whose answer is released by the test (per URL substring). */
function controlledFetch() {
  const pending = [];
  const fetchMock = vi.fn((url) => {
    if (url.includes("action=revoke_session")) {
      return Promise.resolve(okResponse({ revoked: true }));
    }
    if (url.includes("action=exchange_session")) {
      return Promise.resolve(okResponse({ session_token: "session-B", expires_at: "2099-01-01T00:00:00.000Z" }));
    }
    return new Promise((resolve, reject) => {
      pending.push({ url, resolve, reject });
    });
  });
  const release = (urlPart, json) => {
    const index = pending.findIndex((p) => p.url.includes(urlPart));
    const [entry] = pending.splice(index, 1);
    entry.resolve(okResponse(json));
  };
  const fail = (urlPart, error) => {
    const index = pending.findIndex((p) => p.url.includes(urlPart));
    const [entry] = pending.splice(index, 1);
    entry.reject(error);
  };
  return { fetchMock, release, fail, pending };
}

/** Save an owner session's expiry the way the store does (tied to its token). */
const saveSessionExpiry = (token, expiresAt) =>
  localStorage.setItem(
    "health-session-expires-at",
    JSON.stringify({ owner: authFingerprint(`session:${token}`), expiresAt }),
  );

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("health store: data stays with the sign-in it was loaded for", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("location", { hash: "" });
  });

  it("drops a fetch that started before sign-out", async () => {
    localStorage.setItem("health-session-token", "session-A");
    const { fetchMock, release } = controlledFetch();
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    const inFlight = store.fetchHealth();
    await store.revokeSession();
    release("session_token=session-A", payloadA);
    await inFlight;
    expect(store.data).toBeNull();
    expect(store.source).toBe("");
    expect(store.loading).toBe(false);
    expect(sessionStorage.getItem("health-payload-cache-v1")).toBeNull();
  });

  it("drops a fetch that started before switching account, and loads the new one", async () => {
    localStorage.setItem("health-session-token", "session-A");
    const { fetchMock, release } = controlledFetch();
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    const fetchA = store.fetchHealth();
    await store.exchangeSession("google-id-token-B");
    const fetchB = store.fetchHealth();
    expect(fetchMock).toHaveBeenCalledWith(`${HEALTH_API_URL}?session_token=session-B`);
    release("session_token=session-A", payloadA);
    await fetchA;
    expect(store.data).toBeNull();
    expect(store.loading).toBe(true);
    release("session_token=session-B", payloadB);
    await fetchB;
    expect(store.data.bodyComposition[0].weightKg).toBe(62.2);
    expect(store.loading).toBe(false);
    expect(store.isDataCurrent()).toBe(true);
  });

  it("drops a fetch whose sign-in changed in another tab", async () => {
    localStorage.setItem("health-session-token", "session-A");
    const { fetchMock, release } = controlledFetch();
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    const inFlight = store.fetchHealth();
    localStorage.setItem("health-session-token", "session-B");
    release("session_token=session-A", payloadA);
    await inFlight;
    expect(store.data).toBeNull();
    expect(store.loading).toBe(false);
  });

  it("drops a failed fetch that started before sign-out instead of showing its error or sample", async () => {
    localStorage.setItem("health-session-token", "session-A");
    const { fetchMock, fail } = controlledFetch();
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    const inFlight = store.fetchHealth();
    await store.revokeSession();
    fail("session_token=session-A", new Error("network down"));
    await inFlight;
    expect(store.data).toBeNull();
    expect(store.error).toBe("");
    expect(store.source).toBe("");
  });

  it("drops the sample fallback when the sign-in changes while it loads", async () => {
    const { fetchMock, fail } = controlledFetch();
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    const inFlight = store.fetchHealth();
    // Sign in while the failure is being handled (after the first
    // check, before the sample has been imported).
    fail(HEALTH_API_URL, {
      get message() {
        localStorage.setItem("health-session-token", "session-B");
        return "network down";
      },
    });
    await inFlight;
    expect(store.source).not.toBe("mock");
    expect(store.data).toBeNull();
  });

  it("does not reuse a payload cached for another owner session", async () => {
    sessionStorage.setItem(
      "health-payload-cache-v1",
      JSON.stringify({
        mode: "session",
        owner: authFingerprint("session:session-A"),
        savedAt: Date.now(),
        payload: payloadA,
      }),
    );
    localStorage.setItem("health-session-token", "session-B");
    const fetchMock = vi.fn(async () => okResponse(payloadB));
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    await store.fetchHealth();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.data.bodyComposition[0].weightKg).toBe(62.2);
  });

  it("says loaded data is not current once the sign-in changed", async () => {
    localStorage.setItem("health-session-token", "session-A");
    vi.stubGlobal("fetch", vi.fn(async () => okResponse(payloadA)));
    const store = useHealthStore();
    expect(store.isDataCurrent()).toBe(false);
    await store.fetchHealth();
    expect(store.isDataCurrent()).toBe(true);
    const keyA = store.webMcpSessionKey();
    expect(keyA).not.toBe("");
    localStorage.setItem("health-session-token", "session-B");
    expect(store.isDataCurrent()).toBe(false);
    expect(store.webMcpSessionKey()).not.toBe(keyA);
    localStorage.clear();
    expect(store.webMcpSessionKey()).toBe("");
  });
});

describe("health store: expiry", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("location", { hash: "" });
  });

  it("isPast only accepts valid past times", () => {
    expect(isPast("", 0)).toBe(false);
    expect(isPast("not a date", 0)).toBe(false);
    expect(isPast("2026-01-01T00:00:00.000Z", Date.UTC(2026, 0, 2))).toBe(true);
    expect(isPast("2026-01-03T00:00:00.000Z", Date.UTC(2026, 0, 2))).toBe(false);
    expect(authFingerprint("")).toBe("");
    expect(authFingerprint("a")).not.toBe(authFingerprint("b"));
  });

  it("keeps the owner session's expiry from the exchange and clears it on sign-out", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ session_token: "s", expires_at: "2099-01-01T00:00:00.000Z" })));
    const store = useHealthStore();
    await store.exchangeSession("id");
    expect(JSON.parse(localStorage.getItem("health-session-expires-at"))).toEqual({
      owner: authFingerprint("session:s"),
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    expect(store.isAuthExpiryKnown()).toBe(true);
    await store.revokeSession();
    expect(localStorage.getItem("health-session-expires-at")).toBeNull();
  });

  it("stores no expiry when the exchange does not report one", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ session_token: "s" })));
    const store = useHealthStore();
    await store.exchangeSession("id");
    expect(localStorage.getItem("health-session-token")).toBe("s");
    expect(localStorage.getItem("health-session-expires-at")).toBeNull();
  });

  it("ends an owner session whose known expiry has passed, without asking the API", async () => {
    localStorage.setItem("health-session-token", "session-A");
    vi.stubGlobal("fetch", vi.fn(async () => okResponse(payloadA)));
    const store = useHealthStore();
    await store.fetchHealth();
    expect(store.data).not.toBeNull();
    // Token unchanged; only the clock passes the expiry.
    saveSessionExpiry("session-A", "2026-01-01T00:00:00.000Z");
    expect(store.expireIfNeeded()).toBe(true);
    expect(store.data).toBeNull();
    expect(store.error).toBe("AUTH 401: session expired or invalid");
    expect(localStorage.getItem("health-session-token")).toBeNull();
    expect(store.hasSession).toBe(false);
    expect(store.expireIfNeeded()).toBe(false);
  });

  it("keeps an owner session without a known expiry (the API decides)", () => {
    localStorage.setItem("health-session-token", "session-A");
    const store = useHealthStore();
    expect(store.isAuthExpired()).toBe(false);
  });

  it("ends a share view once the link's expiry passes, with the token unchanged", async () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    vi.stubGlobal("location", { hash: "#share=share-A" });
    const fetchMock = vi.fn(async () => okResponse({ ...payloadA, _share: { expires_at: expiresAt } }));
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    await store.fetchHealth();
    expect(store.isAuthExpired()).toBe(false);
    const later = Date.parse(expiresAt) + 1;
    expect(store.isAuthExpired(later)).toBe(true);
    expect(store.expireIfNeeded(later)).toBe(true);
    expect(store.data).toBeNull();
    expect(store.error).toBe("AUTH 401: share session expired or invalid");
    expect(sessionStorage.getItem("health-payload-cache-v1")).toBeNull();
  });

  it("does not fetch at all when the sign-in has already expired", async () => {
    localStorage.setItem("health-session-token", "session-A");
    saveSessionExpiry("session-A", "2026-01-01T00:00:00.000Z");
    const fetchMock = vi.fn(async () => okResponse(payloadA));
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    await store.fetchHealth();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.error).toBe("AUTH 401: session expired or invalid");
  });

  it("does not apply an old link's expiry to a newly opened link", async () => {
    vi.stubGlobal("location", { hash: "#share=share-A" });
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ ...payloadA, _share: { expires_at: new Date(Date.now() + 60_000).toISOString() } })));
    const store = useHealthStore();
    await store.fetchHealth();
    vi.stubGlobal("location", { hash: "#share=share-B" });
    expect(store.isAuthExpired(Date.now() + 120_000)).toBe(false);
  });
});
