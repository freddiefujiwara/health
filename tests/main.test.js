import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// main.js runs on import: it optionally shows the staging banner, builds
// the router with lazily loaded views, and mounts the app into #app.
// Each case re-imports it at a different route so every lazy view loader
// runs, signed out so the API answers with the login gate.
describe("main", () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = '<div id="app"></div>';
    delete window.google;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ status: 401, error: "missing id token" }),
      })),
    );
    vi.stubEnv("BASE_URL", "/health/");
    vi.stubEnv("VITE_STAGING", "");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete window.google;
    document.body.innerHTML = "";
    document
      .querySelectorAll('script[src="https://accounts.google.com/gsi/client"]')
      .forEach((el) => el.remove());
  });

  it.each([
    "/health/",
    "/health/body",
    "/health/nutrition",
    "/health/nutrition/weekly/balance",
    "/health/steps",
    "/health/labs",
    "/health/activity",
  ])("mounts the app at %s without a staging banner", async (path) => {
    window.history.replaceState(null, "", path);
    await import("../src/main.js");
    const app = document.getElementById("app");
    expect(app.querySelector("h1").textContent).toBe("健康可視化");
    expect(document.body.textContent).not.toContain("STAGING");
  });

  it("shows the staging banner in a staging build", async () => {
    vi.stubEnv("BASE_URL", "/health/staging/");
    vi.stubEnv("VITE_STAGING", "1");
    window.history.replaceState(null, "", "/health/staging/");
    await import("../src/main.js");
    expect(document.body.textContent).toContain("STAGING");
    expect(document.getElementById("app").querySelector("h1").textContent).toBe("健康可視化");
  });
});
