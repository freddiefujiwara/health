import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { createRouter, createMemoryHistory } from "vue-router";
import { defineComponent, h } from "vue";
import App from "@/App.vue";
import { useAppShellViewModel } from "@/features/app/useAppShellViewModel";
import { useHealthStore } from "@/stores/health";
import { useUiStore } from "@/stores/ui";

const stubView = { template: "<div>view-body</div>" };

function buildApp(setupStore) {
  const pinia = createPinia();
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", component: stubView }],
  });
  const store = useHealthStore(pinia);
  store.data = {};
  store.source = "live";
  store.lastFetchedAt = Date.now();
  if (setupStore) setupStore(store);
  const wrapper = mount(App, { global: { plugins: [pinia, router] } });
  return { wrapper, store, ui: useUiStore(pinia), router };
}

// Mount the view model on its own so its returned refs/computeds can be
// read directly (authError is not rendered by App).
function buildViewModel({ withButtonRoot = true } = {}) {
  const pinia = createPinia();
  const store = useHealthStore(pinia);
  let vm;
  const Host = defineComponent({
    setup() {
      vm = useAppShellViewModel();
      return () =>
        withButtonRoot ? h("div", { ref: vm.googleButtonRoot }) : h("div");
    },
  });
  const wrapper = mount(Host, { global: { plugins: [pinia] } });
  return { wrapper, store, vm: () => vm };
}

function stubGoogle() {
  const initialize = vi.fn();
  const renderButton = vi.fn();
  window.google = { accounts: { id: { initialize, renderButton } } };
  return { initialize, renderButton };
}

describe("app shell branches", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
    delete window.google;
    document.head
      .querySelectorAll('script[src="https://accounts.google.com/gsi/client"]')
      .forEach((el) => el.remove());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete window.google;
  });

  it("privacy, theme, and logout buttons act on click", async () => {
    localStorage.setItem("health-session-token", "saved-token");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ status: 401, error: "missing id token" }),
      })),
    );
    const { wrapper, ui } = buildApp();
    await flushPromises();

    const privacy = wrapper.findAll("button").find((b) => b.text() === "数値を隠す");
    await privacy.trigger("click");
    expect(ui.privateMode).toBe(true);

    const theme = wrapper.findAll("button").find((b) => b.attributes("title") === "テーマ切り替え");
    const before = ui.theme;
    await theme.trigger("click");
    expect(ui.theme).not.toBe(before);

    const logout = wrapper.findAll("button").find((b) => b.attributes("title") === "サインアウト");
    expect(logout).toBeTruthy();
    await logout.trigger("click");
    await flushPromises();
    expect(
      wrapper.findAll("button").some((b) => b.attributes("title") === "サインアウト"),
    ).toBe(false);
  });

  it("share banner without an expiry omits the expiry label", async () => {
    const { wrapper } = buildApp((store) => {
      store.shareMode = true;
      store.shareExpiresAt = "";
    });
    await flushPromises();
    expect(wrapper.text()).toContain("医師向け閲覧リンクで表示中です");
    expect(wrapper.text()).not.toContain("まで有効");
  });

  it("shows a non-auth error above the view", async () => {
    const { wrapper } = buildApp((store) => {
      store.error = "network down";
    });
    await flushPromises();
    expect(wrapper.text()).toContain("network down");
  });

  it("labels mock data when signed in with a saved session", async () => {
    localStorage.setItem("health-session-token", "saved-token");
    const { wrapper } = buildApp((store) => {
      store.source = "mock";
    });
    await flushPromises();
    expect(wrapper.text()).toContain("サンプルデータを表示しています。");
  });

  it("shows the script error when the Google script fails to load", async () => {
    const pinia = createPinia();
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/:pathMatch(.*)*", component: stubView }],
    });
    const store = useHealthStore(pinia);
    store.error = "AUTH 401: missing id token";
    const wrapper = mount(App, { global: { plugins: [pinia, router] } });
    await flushPromises();
    const script = document.head.querySelector(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    expect(script).toBeTruthy();
    script.onerror();
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain("Googleログインスクリプトの読み込みに失敗しました");
  });

  it("authError reflects AUTH-prefixed store errors", () => {
    const { store, vm } = buildViewModel();
    expect(vm().authError.value).toBe(false);
    store.error = "AUTH 403: forbidden email";
    expect(vm().authError.value).toBe(true);
    // The gate maps a directly-reported expired session, too.
    store.error = "AUTH 401: session expired or invalid";
    expect(vm().gateErrorMessage.value).toContain("ログインの有効期限が切れました");
  });

  it("logs out on a non-expiry AUTH error while signed in", async () => {
    localStorage.setItem("health-session-token", "saved-token");
    const { store, vm } = buildViewModel();
    await flushPromises();
    expect(vm().idToken.value).toBe("saved-token");
    vi.spyOn(store, "revokeSession").mockImplementation(() => {});
    vi.spyOn(store, "fetchHealth").mockImplementation(async () => {});
    store.error = "AUTH 403: forbidden email";
    await flushPromises();
    expect(store.revokeSession).toHaveBeenCalled();
    expect(vm().idToken.value).toBe("");
    expect(vm().gateErrorMessage.value).not.toContain("有効期限が切れました");
  });

  it("renders the Google button and exchanges the credential", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "dummy-client-id");
    const { initialize, renderButton } = stubGoogle();
    const { store, vm } = buildViewModel();
    await flushPromises();
    expect(initialize).toHaveBeenCalledWith(
      expect.objectContaining({ client_id: "dummy-client-id" }),
    );
    expect(renderButton).toHaveBeenCalled();

    const callback = initialize.mock.calls[0][0].callback;
    await callback();
    await callback({});
    expect(vm().idToken.value).toBe("");

    vi.spyOn(store, "exchangeSession").mockResolvedValueOnce("");
    vi.spyOn(store, "fetchHealth").mockImplementation(async () => {});
    await callback({ credential: "dummy-credential" });
    expect(vm().idToken.value).toBe("");
    expect(store.fetchHealth).not.toHaveBeenCalled();

    store.exchangeSession.mockResolvedValueOnce("session-token");
    await callback({ credential: "dummy-credential" });
    expect(vm().idToken.value).toBe("session-token");
    expect(store.fetchHealth).toHaveBeenCalled();
  });

  it("does not render the Google button without a client id", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "");
    const { initialize } = stubGoogle();
    buildViewModel();
    await flushPromises();
    expect(initialize).not.toHaveBeenCalled();
  });

  it("does not render the Google button when the API vanished", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "dummy-client-id");
    const { initialize } = stubGoogle();
    const { wrapper } = buildViewModel();
    delete window.google;
    await flushPromises();
    await wrapper.vm.$nextTick();
    expect(initialize).not.toHaveBeenCalled();
  });

  it("does not render the Google button without a root element", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "dummy-client-id");
    const { initialize } = stubGoogle();
    buildViewModel({ withButtonRoot: false });
    await flushPromises();
    expect(initialize).not.toHaveBeenCalled();
  });

  it("marks Google ready when the script loads", async () => {
    vi.stubEnv("VITE_GOOGLE_CLIENT_ID", "dummy-client-id");
    const { vm } = buildViewModel();
    const script = document.head.querySelector(
      'script[src="https://accounts.google.com/gsi/client"]',
    );
    expect(script).toBeTruthy();
    const { initialize } = stubGoogle();
    script.onload();
    await flushPromises();
    expect(initialize).toHaveBeenCalled();
    expect(vm().googleScriptError.value).toBe(false);
  });
});
