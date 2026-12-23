import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia } from "pinia";
import { defineComponent, h } from "vue";
import QRCode from "qrcode";
import BarChart from "@/components/BarChart.vue";
import LineChart from "@/components/LineChart.vue";
import StackedBarChart from "@/components/StackedBarChart.vue";
import ShareSessionCard from "@/components/ShareSessionCard.vue";
import { useChartResize } from "@/composables/useChartResize";
import { useHealthStore } from "@/stores/health";

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn(async () => "data:image/png;base64,TESTQR"),
  },
}));

describe("chart branches", () => {
  it("bar chart: plain labels in the tooltip, private axis, guideline fallback label", async () => {
    const wrapper = mount(BarChart, {
      props: {
        points: [
          { date: "0時", value: 10 },
          { date: "5時", value: 42 },
        ],
        labelType: "plain",
        unit: "件",
        hideAxisInPrivate: true,
        guidelineValue: 30,
      },
    });
    expect(wrapper.find("g.chart-y-axis").exists()).toBe(true);
    expect(wrapper.text()).toContain("30件");
    await wrapper.findAll("rect.hit")[0].trigger("pointerenter");
    expect(wrapper.find(".chart-tooltip").text()).toContain("0時");
  });

  it("line chart: year ticks for ranges over 550 days", () => {
    const wrapper = mount(LineChart, {
      props: {
        points: [
          { date: "2024-01-01", value: 90 },
          { date: "2026-06-01", value: 85 },
        ],
        unit: "kg",
      },
    });
    expect(wrapper.text()).toContain("2024");
  });

  it("stacked bar chart: unknown-only tooltip, private axis, single point, prop updates", async () => {
    const wrapper = mount(StackedBarChart, {
      props: {
        points: [
          { date: "2026-01-01", totalKg: 90, fatKg: 0, muscleKg: 0, otherKg: 0, unknownKg: 90 },
        ],
        hideAxisInPrivate: true,
      },
    });
    expect(wrapper.find("g.chart-y-axis").exists()).toBe(true);
    await wrapper.findAll("rect.hit")[0].trigger("pointerenter");
    expect(wrapper.find(".chart-tooltip").text()).toContain("内訳なし");

    await wrapper.setProps({
      points: [
        { date: "2026-01-01", totalKg: 90, fatKg: 27, muscleKg: 55, otherKg: 8, unknownKg: 0 },
        { date: "2026-01-08", totalKg: 89, fatKg: 26, muscleKg: 55, otherKg: 8, unknownKg: 0 },
      ],
    });
    expect(wrapper.findAll("rect.segment-fatKg")).toHaveLength(2);
  });
});

describe("useChartResize", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function buildHost({ withRoot = true } = {}) {
    const render = vi.fn();
    let api;
    const Host = defineComponent({
      setup() {
        api = useChartResize(render);
        return () => (withRoot ? h("div", { ref: api.root }) : h("div"));
      },
    });
    const wrapper = mount(Host);
    return { wrapper, render, api: () => api };
  }

  it("observes the root and re-renders on resize", () => {
    let callback;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb) {
          callback = cb;
        }
        observe = observe;
        disconnect = disconnect;
      },
    );
    const { wrapper, render, api } = buildHost();
    expect(observe).toHaveBeenCalledTimes(1);
    expect(render).toHaveBeenCalledTimes(1);
    callback([{ contentRect: { width: 640 } }]);
    expect(api().width.value).toBe(640);
    expect(render).toHaveBeenCalledTimes(2);
    wrapper.unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it("skips observing when there is no root element", () => {
    const observe = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = observe;
        disconnect = vi.fn();
      },
    );
    const { render } = buildHost({ withRoot: false });
    expect(observe).not.toHaveBeenCalled();
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("renders once without ResizeObserver", () => {
    vi.stubGlobal("ResizeObserver", undefined);
    const { wrapper, render } = buildHost();
    expect(render).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});

describe("share session card branches", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    QRCode.toDataURL.mockResolvedValue("data:image/png;base64,TESTQR");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function buildCard(issued = true) {
    const pinia = createPinia();
    const store = useHealthStore(pinia);
    if (issued) {
      store.issuedShare = {
        token: "dummy-token",
        expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      };
    }
    const wrapper = mount(ShareSessionCard, { global: { plugins: [pinia] } });
    return { wrapper, store };
  }

  it("hides the QR image when QR generation fails", async () => {
    QRCode.toDataURL.mockRejectedValueOnce(new Error("qr failed"));
    const { wrapper, store } = buildCard(false);
    store.issuedShare = {
      token: "dummy-token",
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    };
    await flushPromises();
    expect(wrapper.find("input.share-url-input").exists()).toBe(true);
    expect(wrapper.find("img").exists()).toBe(false);
  });

  it("shows fallback messages when issue/revoke throw non-Errors", async () => {
    const { wrapper, store } = buildCard(false);
    vi.spyOn(store, "issueShare").mockRejectedValueOnce({});
    await wrapper.findAll("button").find((b) => b.text().includes("発行")).trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("発行に失敗しました");

    store.issuedShare = {
      token: "dummy-token",
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    };
    await flushPromises();
    vi.spyOn(store, "revokeShare").mockRejectedValueOnce(new Error("revoke down"));
    await wrapper.findAll("button").find((b) => b.text().includes("無効化")).trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("revoke down");

    store.revokeShare.mockRejectedValueOnce({});
    await wrapper.findAll("button").find((b) => b.text().includes("無効化")).trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("無効化に失敗しました");
  });

  it("falls back to execCommand copy when the clipboard API fails", async () => {
    vi.stubGlobal("navigator", {
      ...navigator,
      clipboard: { writeText: vi.fn(async () => { throw new Error("denied"); }) },
    });
    document.execCommand = vi.fn(() => true);
    const { wrapper } = buildCard();
    await flushPromises();
    await wrapper.findAll("button").find((b) => b.text().includes("コピー")).trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("コピーしました");
    delete document.execCommand;
  });

  it("reports copy failure when every copy path fails", async () => {
    vi.stubGlobal("navigator", {
      ...navigator,
      clipboard: { writeText: vi.fn(async () => { throw new Error("denied"); }) },
    });
    document.execCommand = vi.fn(() => { throw new Error("nope"); });
    const { wrapper } = buildCard();
    await flushPromises();
    await wrapper.findAll("button").find((b) => b.text().includes("コピー")).trigger("click");
    await flushPromises();
    expect(wrapper.text()).toContain("コピーできませんでした");
    delete document.execCommand;
  });

  it("ignores a copy that finishes after the URL changed", async () => {
    let resolveCopy;
    vi.stubGlobal("navigator", {
      ...navigator,
      clipboard: {
        writeText: vi.fn(() => new Promise((resolve) => { resolveCopy = resolve; })),
      },
    });
    const { wrapper, store } = buildCard();
    await flushPromises();
    const click = wrapper.findAll("button").find((b) => b.text().includes("コピー")).trigger("click");
    store.issuedShare = {
      token: "other-token",
      expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
    };
    await flushPromises();
    resolveCopy();
    await click;
    await flushPromises();
    expect(wrapper.text()).not.toContain("コピーしました");
    expect(wrapper.text()).not.toContain("コピーできませんでした");
  });

  it("selects the URL text on focus and ticks the remaining time", async () => {
    vi.useFakeTimers();
    const { wrapper } = buildCard();
    await flushPromises();
    const input = wrapper.find("input.share-url-input");
    await input.trigger("focus");
    expect(input.element.selectionEnd).toBe(input.element.value.length);
    const before = wrapper.text();
    vi.advanceTimersByTime(20000);
    await flushPromises();
    expect(wrapper.text()).toContain("残り約");
    expect(wrapper.text()).toBe(before);
    wrapper.unmount();
  });
});
