import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { ref } from "vue";
import BarChart from "@/components/BarChart.vue";
import LineChart from "@/components/LineChart.vue";
import StackedBarChart from "@/components/StackedBarChart.vue";

// Capture each chart's render callback so it can be invoked after
// unmount, when the root element ref has been cleared.
const renders = [];
vi.mock("@/composables/useChartResize", () => ({
  useChartResize: (render) => {
    renders.push(render);
    return { root: ref(null), width: ref(320) };
  },
}));

describe("charts without a root element", () => {
  it.each([
    ["BarChart", BarChart, { points: [{ date: "2026-01-01", value: 1 }] }],
    ["LineChart", LineChart, { points: [{ date: "2026-01-01", value: 1 }] }],
    [
      "StackedBarChart",
      StackedBarChart,
      { points: [{ date: "2026-01-01", totalKg: 90, fatKg: 27, muscleKg: 55, otherKg: 8, unknownKg: 0 }] },
    ],
  ])("%s render is a no-op after unmount", (_name, component, props) => {
    renders.length = 0;
    const wrapper = mount(component, { props });
    wrapper.unmount();
    expect(() => renders[0]()).not.toThrow();
  });
});
