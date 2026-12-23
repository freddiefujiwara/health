import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { createHealthWebMcpTools } from "@/webmcpTools";
import { createHealthWebMcpWriteTools } from "@/webmcpWriteTools";
import { SESSION_CHANGED_ERROR } from "@/webmcp";
import { useHealthStore } from "@/stores/health";
import { normalizeHealth } from "@/domain/normalize";

describe("webmcp branches", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("list_daily_records sorts newest first even when input is descending", async () => {
    const store = {
      data: normalizeHealth({
        daily_nutrition: [
          { date: "2026-01-03", intake_kcal: 2000, completeness: "完了" },
          { date: "2026-01-01", intake_kcal: 1900, completeness: "完了" },
        ],
        steps: [{ date: "2026-01-02", steps: 8000 }],
      }),
      loading: false,
      source: "live",
      dataScope: "full",
      dataOwner: "owner-a",
      currentOwner: "owner-a",
      lastFetchedAt: Date.now(),
      fetchHealth: vi.fn(async () => {}),
      isAuthExpiryKnown: () => true,
      isDataCurrent() {
        return Boolean(store.data) && store.dataOwner === store.currentOwner;
      },
    };
    const tool = createHealthWebMcpTools(store).find((t) => t.name === "list_daily_records");
    const result = await tool.execute({});
    expect(result.records.map((r) => r.date)).toEqual([
      "2026-01-03",
      "2026-01-02",
      "2026-01-01",
    ]);
  });

  it("write tools refuse when there is no sign-in at all", async () => {
    setActivePinia(createPinia());
    const store = useHealthStore();
    for (const tool of createHealthWebMcpWriteTools(store)) {
      expect(await tool.execute()).toEqual({ error: SESSION_CHANGED_ERROR });
    }
  });
});
