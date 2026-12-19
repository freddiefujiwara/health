// A saved expiry, a cached payload or loaded data is only reused for
// exactly the same sign-in: the fingerprint is the full SHA-256 of the
// token, so two tokens that collided under the old short (32-bit FNV-1a)
// fingerprint, or a value saved under that old fingerprint, never count
// as the same sign-in (synthetic data only).
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { authFingerprint, useHealthStore } from "@/stores/health";
import { createGuardedHealthWebMcpTools } from "@/webmcpTools";

// Fingerprint saved by earlier versions (32-bit FNV-1a, 8 hex digits).
function legacyFingerprint(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

// Two different session tokens, and two share tokens, that share the
// old short fingerprint.
const SESSION_A = "token-126wu";
const SESSION_B = "token-1dwfa";
const SHARE_A = "token-6vl8";
const SHARE_B = "token-npd6";

const payloadA = { body_composition: [{ date: "2026-07-25", measurement_type: "TANITA", weight_kg: 71.1 }] };
const payloadB = { body_composition: [{ date: "2026-07-26", measurement_type: "TANITA", weight_kg: 62.2 }] };
const okResponse = (json) => ({ ok: true, json: async () => json });
const FUTURE = "2099-01-01T00:00:00.000Z";
const uiStore = { privateMode: false, privacySuspended: false };
const bodyTool = (store) =>
  createGuardedHealthWebMcpTools(store, uiStore).find((tool) => tool.name === "list_body_composition");

describe("health store: sign-in fingerprint is an exact, collision-resistant match", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("location", { hash: "" });
  });

  it("the test tokens really collide under the old fingerprint", () => {
    expect(legacyFingerprint(`session:${SESSION_A}`)).toBe(legacyFingerprint(`session:${SESSION_B}`));
    expect(legacyFingerprint(`share:${SHARE_A}`)).toBe(legacyFingerprint(`share:${SHARE_B}`));
  });

  it("is the full SHA-256 of the sign-in key", () => {
    const key = `session:${SESSION_A}`;
    expect(authFingerprint(key)).toBe(createHash("sha256").update(key).digest("hex"));
    expect(authFingerprint(`session:${SESSION_A}`)).not.toBe(authFingerprint(`session:${SESSION_B}`));
    // Same key twice (memoised) gives the same value; "" stays "".
    expect(authFingerprint(key)).toBe(authFingerprint(key));
    expect(authFingerprint("")).toBe("");
  });

  it("does not reuse an owner session's saved expiry for another token", () => {
    localStorage.setItem("health-session-token", SESSION_A);
    localStorage.setItem(
      "health-session-expires-at",
      JSON.stringify({ owner: authFingerprint(`session:${SESSION_A}`), expiresAt: FUTURE }),
    );
    localStorage.setItem("health-session-token", SESSION_B);
    const store = useHealthStore();
    expect(store.isAuthExpiryKnown()).toBe(false);
  });

  it("does not reuse a share link's saved expiry for another link", () => {
    sessionStorage.setItem(
      "health-share-expires-at",
      JSON.stringify({ owner: authFingerprint(`share:${SHARE_A}`), expiresAt: FUTURE }),
    );
    vi.stubGlobal("location", { hash: `#share=${SHARE_B}` });
    const store = useHealthStore();
    expect(store.isAuthExpiryKnown()).toBe(false);
  });

  it("treats an expiry saved under the old short fingerprint as unknown", () => {
    localStorage.setItem("health-session-token", SESSION_A);
    localStorage.setItem(
      "health-session-expires-at",
      JSON.stringify({ owner: legacyFingerprint(`session:${SESSION_A}`), expiresAt: FUTURE }),
    );
    const store = useHealthStore();
    expect(store.isAuthExpiryKnown()).toBe(false);
  });

  it("treats a saved expiry with no owner as unknown", () => {
    localStorage.setItem("health-session-token", SESSION_A);
    localStorage.setItem("health-session-expires-at", JSON.stringify({ expiresAt: FUTURE }));
    expect(useHealthStore().isAuthExpiryKnown()).toBe(false);
  });

  it("does not show a payload cached for another owner session", async () => {
    localStorage.setItem("health-session-token", SESSION_B);
    sessionStorage.setItem(
      "health-payload-cache-v1",
      JSON.stringify({
        mode: "session",
        scope: "full",
        owner: authFingerprint(`session:${SESSION_A}`),
        savedAt: Date.now(),
        payload: payloadA,
      }),
    );
    const fetchMock = vi.fn(async () => okResponse(payloadB));
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    await store.fetchHealth();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.data.bodyComposition[0].weightKg).toBe(62.2);
  });

  it("does not show a payload cached under the old short fingerprint", async () => {
    localStorage.setItem("health-session-token", SESSION_A);
    sessionStorage.setItem(
      "health-payload-cache-v1",
      JSON.stringify({
        mode: "session",
        scope: "full",
        owner: legacyFingerprint(`session:${SESSION_A}`),
        savedAt: Date.now(),
        payload: payloadA,
      }),
    );
    const fetchMock = vi.fn(async () => okResponse(payloadB));
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    await store.fetchHealth();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.data.bodyComposition[0].weightKg).toBe(62.2);
  });

  it("a tool never answers another session's loaded data after a switch in another tab", async () => {
    // Session A is signed in with a known expiry and its data is loaded.
    localStorage.setItem("health-session-token", SESSION_A);
    localStorage.setItem(
      "health-session-expires-at",
      JSON.stringify({ owner: authFingerprint(`session:${SESSION_A}`), expiresAt: FUTURE }),
    );
    const fetchMock = vi.fn(async () => okResponse(payloadA));
    vi.stubGlobal("fetch", fetchMock);
    const store = useHealthStore();
    await store.fetchHealth();
    expect(store.data.bodyComposition[0].weightKg).toBe(71.1);
    // Another tab replaces the token with session B (A's expiry record stays).
    localStorage.setItem("health-session-token", SESSION_B);
    fetchMock.mockImplementation(async () => okResponse(payloadB));
    const result = await bodyTool(store).execute({});
    // B's expiry is unknown, so the tool asks the API with B and answers
    // only with B's data.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith(expect.stringContaining(`session_token=${SESSION_B}`));
    expect(result.measurements[0].weightKg).toBe(62.2);
  });
});

describe("health store: nothing from an ended sign-in carries over", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal("location", { hash: "" });
  });

  it("drops the share link issued under a sign-in when that sign-in ends", async () => {
    localStorage.setItem("health-session-token", SESSION_A);
    const store = useHealthStore();
    store.issuedShare = { token: "share-from-A", expiresAt: FUTURE };
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ ok: true })));
    await store.revokeSession();
    expect(store.issuedShare).toBeNull();
  });

  it("ends the owner session when revoking a share link is refused", async () => {
    localStorage.setItem("health-session-token", SESSION_A);
    vi.stubGlobal("fetch", vi.fn(async () => okResponse({ status: 401, error: "session expired or invalid" })));
    const store = useHealthStore();
    store.hasSession = true;
    await expect(store.revokeShare()).rejects.toThrow("AUTH 401: session expired or invalid");
    expect(localStorage.getItem("health-session-token")).toBeNull();
    expect(store.hasSession).toBe(false);
  });

  it("does not end a newer sign-in when an older revoke is refused", async () => {
    localStorage.setItem("health-session-token", SESSION_A);
    let release;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise((resolve) => { release = () => resolve(okResponse({ status: 401 })); })),
    );
    const store = useHealthStore();
    const pending = store.revokeShare();
    // Signed in again as B meanwhile.
    store.endSession();
    localStorage.setItem("health-session-token", SESSION_B);
    release();
    await expect(pending).rejects.toThrow("AUTH 401: unauthorized");
    expect(localStorage.getItem("health-session-token")).toBe(SESSION_B);
  });
});
