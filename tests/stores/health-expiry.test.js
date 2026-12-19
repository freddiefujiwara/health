// Expiry is saved and restored with the sign-in, re-checked right
// before any fetched data is committed, and a sign-in whose expiry is
// unknown is only answered from a fresh request (synthetic data only).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import {
  NOT_SIGNED_IN_ERROR,
  SIGN_IN_CHANGED_ERROR,
  authFingerprint,
  useHealthStore,
} from "../../src/stores/health";

const payloadA = { body_composition: [{ date: "2026-07-25", measurement_type: "TANITA", weight_kg: 71.1 }] };
const payloadB = { body_composition: [{ date: "2026-07-26", measurement_type: "TANITA", weight_kg: 62.2 }] };
const okResponse = (json) => ({ ok: true, json: async () => json });
const FUTURE = "2099-01-01T00:00:00.000Z";
const PAST = "2026-01-01T00:00:00.000Z";

const saveSessionExpiry = (token, expiresAt) =>
  localStorage.setItem(
    "health-session-expires-at",
    JSON.stringify({ owner: authFingerprint(`session:${token}`), expiresAt }),
  );
const saveShareExpiry = (token, expiresAt) =>
  sessionStorage.setItem(
    "health-share-expires-at",
    JSON.stringify({ owner: authFingerprint(`share:${token}`), expiresAt }),
  );

/** A fetch whose single answer is released by the test. */
function heldFetch() {
  let release;
  const fetchMock = vi.fn(
    () =>
      new Promise((resolve) => {
        release = (json) => resolve(okResponse(json));
      }),
  );
  return { fetchMock, release: (json) => release(json) };
}

describe("health store: expiry saved and restored with the sign-in", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("location", { hash: "" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("treats an owner session saved without an expiry as unknown", () => {
    localStorage.setItem("health-session-token", "session-A");
    const store = useHealthStore();
    expect(store.isAuthExpiryKnown()).toBe(false);
    expect(store.isAuthExpired()).toBe(false);
  });

  it("treats an expiry saved in the old format, or for another token, as unknown", () => {
    localStorage.setItem("health-session-token", "session-A");
    localStorage.setItem("health-session-expires-at", PAST);
    const store = useHealthStore();
    expect(store.isAuthExpiryKnown()).toBe(false);
    saveSessionExpiry("session-OTHER", PAST);
    expect(store.isAuthExpiryKnown()).toBe(false);
    expect(store.isAuthExpired()).toBe(false);
    localStorage.setItem("health-session-expires-at", JSON.stringify({ owner: authFingerprint("session:session-A"), expiresAt: 5 }));
    expect(store.isAuthExpiryKnown()).toBe(false);
  });

  it("restores a saved owner session with its expiry (new store, as after a reload)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ session_token: "session-A", expires_at: FUTURE })));
    await useHealthStore().exchangeSession("id");
    setActivePinia(createPinia());
    const restored = useHealthStore();
    expect(restored.isAuthExpiryKnown()).toBe(true);
    expect(restored.isAuthExpired()).toBe(false);
    expect(restored.isAuthExpired(Date.parse(FUTURE) + 1)).toBe(true);
  });

  it("ends a restored owner session whose saved expiry has passed, without asking the API", async () => {
    localStorage.setItem("health-session-token", "session-A");
    saveSessionExpiry("session-A", PAST);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    expect(await store.fetchHealthFresh()).toEqual({ error: "AUTH 401: session expired or invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem("health-session-token")).toBeNull();
  });

  it("saves a share link's expiry with the link and restores it after a reload", async () => {
    vi.stubGlobal("location", { hash: "#share=share-A" });
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ ...payloadA, _share: { expires_at: expiresAt } })));
    const store = useHealthStore();
    expect(store.isAuthExpiryKnown()).toBe(false);
    await store.fetchHealth();
    expect(store.isAuthExpiryKnown()).toBe(true);
    // Reload: the hash is gone, the token and its expiry come back from
    // sessionStorage, and nothing has been loaded yet.
    vi.stubGlobal("location", { hash: "" });
    setActivePinia(createPinia());
    const restored = useHealthStore();
    expect(restored.data).toBeNull();
    expect(restored.isAuthExpiryKnown()).toBe(true);
    expect(restored.isAuthExpired(Date.parse(expiresAt) + 1)).toBe(true);
  });

  it("does not apply a saved share expiry to another link", () => {
    saveShareExpiry("share-A", PAST);
    vi.stubGlobal("location", { hash: "#share=share-B" });
    const store = useHealthStore();
    expect(store.isAuthExpiryKnown()).toBe(false);
    expect(store.isAuthExpired()).toBe(false);
  });

  it("knows no expiry when nobody is signed in", () => {
    expect(useHealthStore().isAuthExpiryKnown()).toBe(false);
  });

  it("keeps working when the share expiry cannot be saved", async () => {
    vi.stubGlobal("location", { hash: "#share=share-A" });
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ ...payloadA, _share: { expires_at: FUTURE } })));
    const store = useHealthStore();
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation((key) => {
      if (key === "health-share-expires-at") throw new Error("quota");
    });
    await store.fetchHealth();
    setItem.mockRestore();
    expect(store.data.bodyComposition[0].weightKg).toBe(71.1);
    expect(store.shareExpiresAt).toBe(FUTURE);
  });
});

describe("health store: expiry re-checked right before committing", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("location", { hash: "" });
  });

  it("commits nothing when the share link expires between fetch and commit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.UTC(2026, 11, 19, 10, 0));
      vi.stubGlobal("location", { hash: "#share=share-A" });
      saveShareExpiry("share-A", "2026-12-19T10:00:30.000Z");
      const { fetchMock, release } = heldFetch();
      vi.stubGlobal("fetch", fetchMock);
      const store = useHealthStore();
      const inFlight = store.fetchHealth();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.UTC(2026, 11, 19, 10, 1));
      release({ ...payloadA, _share: { expires_at: "2026-12-19T10:00:30.000Z" } });
      await inFlight;
      expect(store.data).toBeNull();
      expect(store.rawResponse).toBeNull();
      expect(store.error).toBe("AUTH 401: share session expired or invalid");
      expect(sessionStorage.getItem("health-payload-cache-v1")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("commits nothing when the payload says its share link has already expired", async () => {
    vi.stubGlobal("location", { hash: "#share=share-A" });
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ ...payloadA, _share: { expires_at: PAST } })));
    const store = useHealthStore();
    await store.fetchHealth();
    expect(store.data).toBeNull();
    expect(store.error).toBe("AUTH 401: share session expired or invalid");
    // The expiry stays with the link, so the next load does not even ask.
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await store.fetchHealth();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("commits nothing from the cache when the share link expires right before the commit", async () => {
    const now = Date.UTC(2026, 11, 19, 10, 0);
    const expiresAt = new Date(now + 1000).toISOString();
    vi.stubGlobal("location", { hash: "#share=share-A" });
    sessionStorage.setItem(
      "health-payload-cache-v1",
      JSON.stringify({
        mode: "share",
        scope: "full",
        owner: authFingerprint("share:share-A"),
        savedAt: now,
        payload: { ...payloadA, _share: { expires_at: expiresAt } },
      }),
    );
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    // Not expired when the cache is read; expired by the commit.
    const clock = vi.spyOn(Date, "now");
    clock.mockReturnValueOnce(now).mockReturnValueOnce(now).mockReturnValue(now + 2000);
    const store = useHealthStore();
    await store.fetchHealth();
    clock.mockRestore();
    expect(store.data).toBeNull();
    expect(store.loading).toBe(false);
    expect(store.error).toBe("AUTH 401: share session expired or invalid");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not fall back to sample data once the owner session expired meanwhile", async () => {
    localStorage.setItem("health-session-token", "session-A");
    saveSessionExpiry("session-A", FUTURE);
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw {
        get message() {
          // Expires while the failure is handled, before the sample loads.
          saveSessionExpiry("session-A", PAST);
          return "network down";
        },
      };
    }));
    const store = useHealthStore();
    await store.fetchHealth();
    expect(store.source).not.toBe("mock");
    expect(store.data).toBeNull();
    expect(store.error).toBe("AUTH 401: session expired or invalid");
  });

  it("never commits a payload for a request whose sign-in has ended", () => {
    localStorage.setItem("health-session-token", "session-A");
    const store = useHealthStore();
    const request = store.beginRequest();
    store.endSession();
    expect(store.commitPayload(request, payloadA, "full")).toBe(false);
    expect(store.data).toBeNull();
  });

  it("does not keep a share link issued for a sign-in that ended meanwhile", async () => {
    localStorage.setItem("health-session-token", "session-A");
    const { fetchMock, release } = heldFetch();
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    const pending = store.issueShare();
    store.endSession();
    release({ share_token: "new-share", expires_at: FUTURE });
    await expect(pending).rejects.toThrow(SIGN_IN_CHANGED_ERROR);
    expect(store.issuedShare).toBeNull();
  });

  it("does not keep a share link issued for a session that expired meanwhile", async () => {
    localStorage.setItem("health-session-token", "session-A");
    saveSessionExpiry("session-A", FUTURE);
    const { fetchMock, release } = heldFetch();
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    const pending = store.issueShare();
    saveSessionExpiry("session-A", PAST);
    release({ share_token: "new-share", expires_at: FUTURE });
    await expect(pending).rejects.toThrow("AUTH 401: session expired or invalid");
    expect(store.issuedShare).toBeNull();
    expect(localStorage.getItem("health-session-token")).toBeNull();
  });

  it("ends the owner session when issuing a share link is refused", async () => {
    localStorage.setItem("health-session-token", "session-A");
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ status: 401, error: "session expired or invalid" })));
    const store = useHealthStore();
    await expect(store.issueShare()).rejects.toThrow("AUTH 401: session expired or invalid");
    expect(localStorage.getItem("health-session-token")).toBeNull();
    expect(store.error).toBe("AUTH 401: session expired or invalid");
  });
});

describe("health store: fresh fetch for a sign-in with unknown expiry", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("location", { hash: "" });
  });

  it("asks the API even when data is loaded and cached, and returns that answer", async () => {
    localStorage.setItem("health-session-token", "session-A");
    const fetchMock = vi.fn(async () => okResponse(payloadA));
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    await store.fetchHealth();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockImplementation(async () => okResponse(payloadB));
    const result = await store.fetchHealthFresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.data.bodyComposition[0].weightKg).toBe(62.2);
    expect(store.data.bodyComposition[0].weightKg).toBe(62.2);
  });

  it("ends the session when the API refuses it", async () => {
    localStorage.setItem("health-session-token", "session-A");
    vi.stubGlobal("fetch", vi.fn(async () => okResponse(payloadA)));
    const store = useHealthStore();
    await store.fetchHealth();
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ status: 401, error: "session expired or invalid" })));
    expect(await store.fetchHealthFresh()).toEqual({ error: "AUTH 401: session expired or invalid" });
    expect(store.data).toBeNull();
    expect(localStorage.getItem("health-session-token")).toBeNull();
    expect(store.hasSession).toBe(false);
  });

  it("ends a share view when the API refuses the link", async () => {
    vi.stubGlobal("location", { hash: "#share=share-A" });
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ status: 401, error: "share session expired or invalid" })));
    const store = useHealthStore();
    expect(await store.fetchHealthFresh()).toEqual({ error: "AUTH 401: share session expired or invalid" });
    expect(store.data).toBeNull();
    expect(store.error).toBe("AUTH 401: share session expired or invalid");
  });

  it("returns an error when nobody is signed in, without asking", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await useHealthStore().fetchHealthFresh()).toEqual({ error: NOT_SIGNED_IN_ERROR });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns an error on HTTP and network failures, keeping what the screen shows", async () => {
    localStorage.setItem("health-session-token", "session-A");
    vi.stubGlobal("fetch", vi.fn(async () => okResponse(payloadA)));
    const store = useHealthStore();
    await store.fetchHealth();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503 })));
    expect(await store.fetchHealthFresh()).toEqual({ error: "HTTP 503" });
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(undefined)));
    expect(await store.fetchHealthFresh()).toEqual({ error: "unknown error" });
    expect(store.data.bodyComposition[0].weightKg).toBe(71.1);
  });

  it("drops the answer when the sign-in changed while it was loading", async () => {
    localStorage.setItem("health-session-token", "session-A");
    const { fetchMock, release } = heldFetch();
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    const pending = store.fetchHealthFresh();
    localStorage.setItem("health-session-token", "session-B");
    release(payloadA);
    expect(await pending).toEqual({ error: SIGN_IN_CHANGED_ERROR });
    expect(store.data).toBeNull();
  });

  it("commits nothing when the share link expires before the answer is committed", async () => {
    vi.stubGlobal("location", { hash: "#share=share-A" });
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ ...payloadA, _share: { expires_at: PAST } })));
    const store = useHealthStore();
    expect(await store.fetchHealthFresh()).toEqual({ error: "AUTH 401: share session expired or invalid" });
    expect(store.data).toBeNull();
    expect(sessionStorage.getItem("health-payload-cache-v1")).toBeNull();
  });
});
