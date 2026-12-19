import { defineStore } from "pinia";
import { normalizeHealth } from "@/domain/normalize";
import { parseShareToken } from "@/domain/share";
import { sha256Hex } from "@/domain/sha256";
import { isStagingBuild } from "@/staging-banner.js";

// The API endpoint can be overridden at build time (staging builds set
// VITE_GAS_ENDPOINT to the staging deployment). Production builds leave
// it unset and use the production endpoint below.
export const HEALTH_API_URL =
  import.meta.env.VITE_GAS_ENDPOINT ??
  "https://script.google.com/macros/s/AKfycbxGka-swbhzKbZsVUVzCbIpFHkkBf1Wr8DDsyBsHJtWhZv0LLWjlMqOSQbHHP2Cc3-O/exec";
const PAYLOAD_CACHE_STORAGE_KEY = "health-payload-cache-v1";
// A cached payload younger than this is used as-is; an older one is shown
// immediately and refreshed in the background (stale-while-revalidate).
export const PAYLOAD_CACHE_FRESH_MS = 60 * 1000;
// Never resurrect a payload older than this, even from a long-lived tab.
const PAYLOAD_CACHE_MAX_AGE_MS = 12 * 60 * 60 * 1000;

// Fingerprint of the sign-in a saved expiry, a cached payload or loaded
// data belongs to: the full SHA-256 of the sign-in key, so the token
// itself is not copied anywhere and two different tokens never share a
// fingerprint. Anything saved under another fingerprint (another token,
// or the short fingerprint older versions saved) does not match, so its
// expiry counts as unknown and its data is not reused.
let lastFingerprint = { key: "", value: "" };
export function authFingerprint(authKey) {
  if (!authKey) {
    return "";
  }
  if (lastFingerprint.key !== authKey) {
    lastFingerprint = { key: authKey, value: sha256Hex(authKey) };
  }
  return lastFingerprint.value;
}

/** Exact match of a saved fingerprint to the sign-in `authKey`. */
function isSameAuth(savedOwner, authKey) {
  return typeof savedOwner === "string" && Boolean(authKey) && savedOwner === authFingerprint(authKey);
}

/** True when an ISO expiry time is set and has passed. */
export function isPast(expiresAt, nowMs = Date.now()) {
  const expiresMs = Date.parse(expiresAt);
  return !Number.isNaN(expiresMs) && expiresMs <= nowMs;
}

function readPayloadCache(mode, scope, owner) {
  try {
    const raw = globalThis.sessionStorage?.getItem(PAYLOAD_CACHE_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.mode !== mode || !parsed.payload) {
      return null;
    }
    if ((parsed.scope ?? "full") !== scope) {
      return null;
    }
    // A payload cached for another sign-in (another account or share
    // link) is never shown for this one.
    if ((parsed.owner ?? "") !== owner) {
      return null;
    }
    // Nor a share payload whose link has already expired.
    if (isPast(parsed.payload._share?.expires_at)) {
      return null;
    }
    if (Date.now() - parsed.savedAt > PAYLOAD_CACHE_MAX_AGE_MS) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writePayloadCache(mode, payload, scope, owner) {
  try {
    globalThis.sessionStorage?.setItem(
      PAYLOAD_CACHE_STORAGE_KEY,
      JSON.stringify({ mode, scope, owner, savedAt: Date.now(), payload }),
    );
  } catch {
    // Storage may be unavailable or full; caching is best-effort.
  }
}

function clearPayloadCache() {
  try {
    globalThis.sessionStorage?.removeItem(PAYLOAD_CACHE_STORAGE_KEY);
  } catch {
    // Ignore.
  }
}

// Storage keys are environment-scoped: localStorage is shared across
// the whole origin, so staging builds must never read or overwrite the
// production tokens (same pattern as tweet/alarm).
const storageKey = (base) => (isStagingBuild() ? `${base}:staging` : base);
export const SESSION_TOKEN_STORAGE_KEY = storageKey("health-session-token");
const LEGACY_ID_TOKEN_STORAGE_KEY = "health-google-id-token";
export const SHARE_TOKEN_STORAGE_KEY = storageKey("health-share-token");
export const SESSION_EXPIRES_STORAGE_KEY = storageKey("health-session-expires-at");
export const SHARE_EXPIRES_STORAGE_KEY = storageKey("health-share-expires-at");

const SESSION_EXPIRED_ERROR = "AUTH 401: session expired or invalid";
const SHARE_EXPIRED_ERROR = "AUTH 401: share session expired or invalid";
export const SIGN_IN_CHANGED_ERROR = "The sign-in ended or changed while loading.";
export const NOT_SIGNED_IN_ERROR = "Not signed in.";
export const OWNER_ONLY_ERROR =
  "Only the owner, signed in with Google on this device, can manage share links (not a share-link viewer).";

// Sign-in uses a 30-day owner session issued by the API in exchange for
// the (1-hour) Google ID token; the raw ID token is never stored.
function getSessionToken() {
  return globalThis.localStorage?.getItem(SESSION_TOKEN_STORAGE_KEY) ?? "";
}

// The owner session's expiry (from exchange_session) is saved next to
// the token, tied to it by the token's full SHA-256 fingerprint, and restored with
// it, so an expired session is noticed without asking the API. A
// session saved without one (signed in before the expiry was kept, or
// the API gave none) has an unknown expiry: WebMCP tools then never
// answer from loaded data but make a fresh request the API validates.
function setSessionToken(token, expiresAt = "") {
  if (token) {
    globalThis.localStorage?.setItem(SESSION_TOKEN_STORAGE_KEY, token);
  } else {
    globalThis.localStorage?.removeItem(SESSION_TOKEN_STORAGE_KEY);
  }
  if (token && expiresAt) {
    globalThis.localStorage?.setItem(
      SESSION_EXPIRES_STORAGE_KEY,
      JSON.stringify({ owner: authFingerprint(`session:${token}`), expiresAt }),
    );
  } else {
    globalThis.localStorage?.removeItem(SESSION_EXPIRES_STORAGE_KEY);
  }
}

/**
 * Saved expiry for the sign-in `authKey`, or "" when none was saved for
 * it. Only a value whose full fingerprint matches this exact token
 * counts; one saved for another token, under the older short
 * fingerprint, or in an older format is unknown (and WebMCP tools then
 * make a fresh request the API validates).
 */
function readSavedExpiry(storage, storageKeyName, authKey) {
  try {
    const parsed = JSON.parse(storage?.getItem(storageKeyName) ?? "");
    if (parsed && isSameAuth(parsed.owner, authKey) && typeof parsed.expiresAt === "string") {
      return parsed.expiresAt;
    }
  } catch {
    // Missing or unreadable: unknown.
  }
  return "";
}

function getSessionExpiresAt() {
  return readSavedExpiry(globalThis.localStorage, SESSION_EXPIRES_STORAGE_KEY, `session:${getSessionToken()}`);
}

// A share link's expiry (from the API's _share.expires_at) is saved
// next to the share token in sessionStorage, tied to that token, so a
// reload restores it with the link.
function getShareExpiresAt(shareToken) {
  return readSavedExpiry(globalThis.sessionStorage, SHARE_EXPIRES_STORAGE_KEY, `share:${shareToken}`);
}

function setShareExpiresAt(shareToken, expiresAt) {
  try {
    globalThis.sessionStorage?.setItem(
      SHARE_EXPIRES_STORAGE_KEY,
      JSON.stringify({ owner: authFingerprint(`share:${shareToken}`), expiresAt }),
    );
  } catch {
    // Storage may be unavailable; the in-memory expiry still applies.
  }
}

/** True when `value` is a parseable time (a known expiry). */
function isKnownTime(value) {
  return !Number.isNaN(Date.parse(value));
}

function clearLegacyIdToken() {
  globalThis.localStorage?.removeItem(LEGACY_ID_TOKEN_STORAGE_KEY);
}

function getShareToken() {
  const fromHash = parseShareToken(globalThis.location?.hash ?? "");
  if (fromHash) {
    globalThis.sessionStorage?.setItem(SHARE_TOKEN_STORAGE_KEY, fromHash);
    return fromHash;
  }
  return globalThis.sessionStorage?.getItem(SHARE_TOKEN_STORAGE_KEY) ?? "";
}

/**
 * The sign-in the next request would use: the owner session, else the
 * share link. key is "" when there is neither.
 */
function readAuth() {
  const sessionToken = getSessionToken();
  const shareToken = sessionToken ? "" : getShareToken();
  const key = sessionToken ? `session:${sessionToken}` : shareToken ? `share:${shareToken}` : "";
  return { sessionToken, shareToken, key };
}

/** API URL with the given query parameters (empty values are omitted). */
function buildApiUrl(params) {
  const url = new URL(HEALTH_API_URL);
  for (const [key, value] of Object.entries(params)) {
    if (value) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

/** Call an API action and return its JSON body (throws on HTTP errors). */
async function fetchActionJson(action, params = {}) {
  const response = await fetch(buildApiUrl({ action, ...params }));
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return response.json();
}

/** "AUTH <status>: <message>" for an auth-failure body, else null. */
function authErrorOf(json) {
  return json && (json.status === 401 || json.status === 403)
    ? `AUTH ${json.status}: ${json.error ?? "unauthorized"}`
    : null;
}

export const useHealthStore = defineStore("health", {
  state: () => ({
    data: null,
    loading: false,
    error: "",
    source: "",
    rawResponse: null,
    dataScope: "",
    lastFetchedAt: 0,
    shareMode: false,
    shareExpiresAt: "",
    hasSession: false,
    issuedShare: null,
    // Bumped whenever the sign-in ends or changes (sign-out, sign-in,
    // expiry, refusal). A fetch only commits its result while the epoch
    // and the sign-in it started under are still current.
    sessionEpoch: 0,
    // Fingerprint of the sign-in the loaded data belongs to.
    dataOwner: "",
  }),
  actions: {
    /**
     * Forget everything loaded for the current sign-in (data, cache,
     * in-flight fetches) and show `error` instead.
     */
    endSession(error = "") {
      this.sessionEpoch += 1;
      clearPayloadCache();
      this.data = null;
      this.rawResponse = null;
      this.dataScope = "";
      this.dataOwner = "";
      this.shareExpiresAt = "";
      // A share link issued under the ended sign-in is not shown under
      // the next one.
      this.issuedShare = null;
      this.lastFetchedAt = 0;
      this.source = "";
      this.loading = false;
      this.error = error;
    },

    /**
     * True when the owner session or the share link has expired, by the
     * expiry saved with it.
     */
    isAuthExpired(nowMs = Date.now()) {
      const { sessionToken, shareToken } = readAuth();
      if (sessionToken) {
        return isPast(getSessionExpiresAt(), nowMs);
      }
      return Boolean(shareToken) && isPast(getShareExpiresAt(shareToken), nowMs);
    },

    /**
     * True when the current sign-in's expiry is known (saved with it).
     * When it is not (a login saved before the expiry was kept, or the
     * API gave none), only a fresh request tells whether it is valid.
     */
    isAuthExpiryKnown() {
      const { sessionToken, shareToken } = readAuth();
      if (sessionToken) {
        return isKnownTime(getSessionExpiresAt());
      }
      return Boolean(shareToken) && isKnownTime(getShareExpiresAt(shareToken));
    },

    /**
     * End the sign-in if it has expired (same result as the API's
     * refusal: the owner is sent back to sign-in, a share viewer sees
     * the expired-link screen). Returns true when it had expired.
     */
    expireIfNeeded(nowMs = Date.now()) {
      if (!this.isAuthExpired(nowMs)) {
        return false;
      }
      if (getSessionToken()) {
        setSessionToken("");
        this.hasSession = false;
        this.endSession(SESSION_EXPIRED_ERROR);
      } else {
        this.endSession(SHARE_EXPIRED_ERROR);
      }
      return true;
    },

    /** Fingerprint of the sign-in in use now ("" when there is none). */
    currentAuthOwner() {
      return authFingerprint(readAuth().key);
    },

    /** True when the loaded data belongs to the sign-in in use now. */
    isDataCurrent() {
      return Boolean(this.data) && this.dataOwner === this.currentAuthOwner();
    },

    /**
     * Key that changes whenever the sign-in ends or changes; "" when
     * signed out. Used to drop a WebMCP answer that outlived its sign-in.
     */
    webMcpSessionKey() {
      const owner = this.currentAuthOwner();
      return owner ? `${this.sessionEpoch}:${owner}` : "";
    },

    /** The sign-in (and session epoch) a request starts under. */
    beginRequest() {
      const { sessionToken, shareToken, key } = readAuth();
      return { sessionToken, shareToken, authKey: key, owner: authFingerprint(key), epoch: this.sessionEpoch };
    },

    /**
     * Still the same sign-in the request started under? If not, its
     * result belongs to an ended session and is dropped.
     */
    isRequestCurrent(request) {
      if (this.sessionEpoch !== request.epoch) {
        return false;
      }
      if (readAuth().key !== request.authKey) {
        // Signed in or out in another tab: treat as a switch.
        this.endSession();
        return false;
      }
      return true;
    },

    /**
     * The API refused the sign-in: end it. A refused owner session is
     * dropped so the shell returns to the Google sign-in gate; a share
     * viewer sees the expired-link screen.
     */
    endRefusedSession(request, authError) {
      if (request.sessionToken) {
        setSessionToken("");
        this.hasSession = false;
      }
      this.endSession(authError);
    },

    /**
     * Put a fetched (or cached) payload into the store, but only while
     * the request's sign-in is still current and, checked right before
     * committing, not expired. The share link's expiry from the payload
     * is saved with the link first, so a payload whose link has already
     * expired is never committed. Returns true when committed.
     */
    commitPayload(request, json, scope, fetchedAt = Date.now()) {
      if (!this.isRequestCurrent(request)) {
        return false;
      }
      const shareExpiresAt = json?._share?.expires_at ?? "";
      if (request.shareToken && shareExpiresAt) {
        setShareExpiresAt(request.shareToken, shareExpiresAt);
      }
      if (this.expireIfNeeded()) {
        return false;
      }
      this.shareMode = Boolean(request.shareToken);
      this.hasSession = Boolean(request.sessionToken);
      this.rawResponse = json;
      this.shareExpiresAt = shareExpiresAt;
      this.data = normalizeHealth(json);
      this.dataScope = scope;
      this.dataOwner = request.owner;
      this.lastFetchedAt = fetchedAt;
      this.source = "live";
      return true;
    },

    async fetchActivity() {
      await this.fetchHealth("activity");
    },

    async fetchHealth(scope = "full") {
      if (this.loading) {
        return;
      }
      if (this.expireIfNeeded()) {
        return;
      }

      this.loading = true;
      this.error = "";
      clearLegacyIdToken();
      const request = this.beginRequest();
      const { sessionToken, shareToken, owner } = request;
      this.shareMode = Boolean(shareToken);
      this.hasSession = Boolean(sessionToken);
      const apiUrl = buildApiUrl({
        session_token: sessionToken,
        share_token: shareToken,
        scope: scope === "activity" ? "activity" : "",
      });
      const cacheMode = sessionToken ? "session" : shareToken ? "share" : "google";
      const cached = readPayloadCache(cacheMode, scope, owner);
      if (cached) {
        if (!this.commitPayload(request, cached.payload, scope, cached.savedAt)) {
          // Expired just now: endSession already stopped loading.
          return;
        }
        this.loading = false;
        if (Date.now() - cached.savedAt < PAYLOAD_CACHE_FRESH_MS) {
          return;
        }
        // Stale cache: keep it on screen (loading stays off) and refresh
        // in the background via the normal request below.
      }
      try {
        const response = await fetch(apiUrl);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }

        const json = await response.json();
        if (!this.isRequestCurrent(request)) {
          return;
        }
        const authError = authErrorOf(json);
        if (authError) {
          this.endRefusedSession(request, authError);
          return;
        }

        if (this.commitPayload(request, json, scope)) {
          writePayloadCache(cacheMode, json, scope, owner);
        }
      } catch (error) {
        if (!this.isRequestCurrent(request)) {
          return;
        }
        const message = error?.message ?? "unknown error";

        if (cached && this.data) {
          // Background refresh failed; keep showing the cached payload.
          return;
        }

        if (shareToken) {
          // Never show sample data to a share-link viewer.
          this.error = message;
          this.data = null;
          this.source = "";
          this.rawResponse = null;
          return;
        }

        const isCorsError = message.toLowerCase().includes("failed to fetch");
        if (sessionToken && isCorsError) {
          this.error = "CORS blocked API request. Ensure GAS doGet returns Access-Control-Allow-Origin.";
          this.data = null;
          this.source = "";
          this.rawResponse = null;
          return;
        }

        if (scope === "activity") {
          // The sample payload has no meaningful activity scope; surface
          // the error instead of falling back to it.
          this.error = message;
          this.data = null;
          this.dataScope = "";
          this.source = "";
          this.rawResponse = null;
          return;
        }

        // The sample payload is only a development fallback; load it on
        // demand so it stays out of the initial bundle.
        const { default: sampleApi } = await import("@/mocks/sampleApi.json");
        // Same sign-in, and not expired meanwhile?
        if (!this.isRequestCurrent(request) || this.expireIfNeeded()) {
          return;
        }
        this.error = `${message} (fallback to mock)`;
        this.rawResponse = sampleApi;
        this.data = normalizeHealth(sampleApi);
        this.dataOwner = owner;
        this.source = "mock";
      } finally {
        // A newer sign-in may have started its own fetch meanwhile.
        if (this.sessionEpoch === request.epoch) {
          this.loading = false;
        }
      }
    },

    /**
     * Fetch the full payload from the API now, never from the cache or
     * from data already loaded, and return it: { data } on success,
     * { error } otherwise. Used by WebMCP tools when the sign-in's expiry
     * is unknown, so the API decides whether it is still valid. The
     * result is committed to the store under the same rules as the
     * screen's fetch; a refusal ends the sign-in.
     */
    async fetchHealthFresh() {
      if (this.expireIfNeeded()) {
        return { error: this.error };
      }
      const request = this.beginRequest();
      if (!request.authKey) {
        return { error: NOT_SIGNED_IN_ERROR };
      }
      let json;
      try {
        const response = await fetch(
          buildApiUrl({ session_token: request.sessionToken, share_token: request.shareToken }),
        );
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        json = await response.json();
      } catch (error) {
        return { error: error?.message ?? "unknown error" };
      }
      if (!this.isRequestCurrent(request)) {
        return { error: SIGN_IN_CHANGED_ERROR };
      }
      const authError = authErrorOf(json);
      if (authError) {
        this.endRefusedSession(request, authError);
        return { error: authError };
      }
      if (!this.commitPayload(request, json, "full")) {
        // Expired right before committing.
        return { error: this.error };
      }
      this.error = "";
      writePayloadCache(request.sessionToken ? "session" : "share", json, "full", request.owner);
      return { data: this.data };
    },

    // Exchange a fresh Google ID token for a 30-day owner session and
    // store it together with its expiry. Returns the session token, or
    // "" when the exchange was rejected (the error is surfaced via
    // this.error like other AUTH failures).
    async exchangeSession(idToken) {
      const json = await fetchActionJson("exchange_session", { id_token: idToken });
      const authError = authErrorOf(json);
      if (authError) {
        this.error = authError;
        return "";
      }
      if (!json?.session_token) {
        return "";
      }
      // A new sign-in: drop whatever the previous one loaded or is
      // still loading.
      this.endSession();
      setSessionToken(json.session_token, json.expires_at ?? "");
      this.hasSession = true;
      return json.session_token;
    },

    // Revoke the stored owner session (logout). Best effort: the local
    // copy is dropped even when the API call fails.
    async revokeSession() {
      const sessionToken = getSessionToken();
      this.endSession();
      setSessionToken("");
      this.hasSession = false;
      if (!sessionToken) {
        return;
      }
      try {
        await fetch(buildApiUrl({ action: "revoke_session", session_token: sessionToken }));
      } catch {
        // Logout must not fail on a network error.
      }
    },

    /**
     * Before an owner-only share request made for a WebMCP tool: the
     * owner session (never a share link) must still be the one saved on
     * this device, the same sign-in the tool started under
     * (`expectSessionKey`, from webMcpSessionKey) and not expired.
     * Throws otherwise, so nothing is sent. Nothing is awaited between
     * this check and the request.
     */
    checkOwnerRequest(expectSessionKey) {
      if (this.expireIfNeeded()) {
        throw new Error(this.error);
      }
      if (!readAuth().sessionToken) {
        throw new Error(OWNER_ONLY_ERROR);
      }
      if (this.webMcpSessionKey() !== expectSessionKey) {
        throw new Error(SIGN_IN_CHANGED_ERROR);
      }
    },

    // `expectSessionKey` (WebMCP tools): see checkOwnerRequest.
    async issueShare({ expectSessionKey } = {}) {
      if (expectSessionKey !== undefined) {
        this.checkOwnerRequest(expectSessionKey);
      }
      const request = this.beginRequest();
      const json = await fetchActionJson("issue_share", { session_token: request.sessionToken });
      // The new link is only kept for the sign-in that asked for it,
      // and only while that sign-in is still valid.
      if (!this.isRequestCurrent(request)) {
        throw new Error(SIGN_IN_CHANGED_ERROR);
      }
      const authError = authErrorOf(json);
      if (authError) {
        this.endRefusedSession(request, authError);
        throw new Error(authError);
      }
      if (this.expireIfNeeded()) {
        throw new Error(SESSION_EXPIRED_ERROR);
      }
      this.issuedShare = { token: json.share_token, expiresAt: json.expires_at };
      return this.issuedShare;
    },

    // `expectSessionKey` (WebMCP tools): see checkOwnerRequest.
    async revokeShare({ expectSessionKey } = {}) {
      if (expectSessionKey !== undefined) {
        this.checkOwnerRequest(expectSessionKey);
      }
      const request = this.beginRequest();
      const json = await fetchActionJson("revoke_share", { session_token: request.sessionToken });
      const authError = authErrorOf(json);
      if (authError) {
        // A refusal ends the sign-in it was made with, like any other
        // authenticated request (unless that sign-in already ended).
        if (this.isRequestCurrent(request)) {
          this.endRefusedSession(request, authError);
        }
        throw new Error(authError);
      }
      // The card of a sign-in that ended or expired meanwhile is not
      // touched (ending it already cleared its link).
      if (!this.isRequestCurrent(request)) {
        throw new Error(SIGN_IN_CHANGED_ERROR);
      }
      if (this.expireIfNeeded()) {
        throw new Error(SESSION_EXPIRED_ERROR);
      }
      this.issuedShare = null;
    },
  },
});
