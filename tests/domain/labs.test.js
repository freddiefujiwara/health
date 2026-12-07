import { describe, expect, it } from "vitest";
import { bloodPressureEntry, featuredLabSeries, featuredLabSlug, groupLabResults, labItemSeries, labItemUnit } from "../../src/domain/labs";

const rows = [
  { date: "2026-08-20", panel: "血液検査", item: "γ-GTP", value: 178, valueNumber: 178, unit: "IU/L" },
  { date: "2026-08-20", panel: "血液検査", item: "色調", value: "淡黄色", valueNumber: null, unit: "" },
  { date: "2025-02-06", panel: "血液検査", item: "γ-GTP", value: 334, valueNumber: 334, unit: "IU/L" },
  { date: "2025-02-06", panel: "血液検査", item: "AST", value: 35, valueNumber: 35, unit: "IU/L" },
  { date: "2026-08-20", panel: "血液検査", item: "AST", value: 26, valueNumber: 26, unit: "IU/L" },
  { date: "2024-11-14", panel: "血液検査", item: "γ-GTP", value: 263, valueNumber: 263, unit: "IU/L" },
  { date: "2023-10-12", panel: "血液検査", item: "γ-GTP", value: 261, valueNumber: 261, unit: "IU/L" },
];

describe("lab helpers", () => {
  it("groups by date, newest first", () => {
    const groups = groupLabResults(rows);
    expect(groups.map((g) => g.date)).toEqual(["2026-08-20", "2025-02-06", "2024-11-14", "2023-10-12"]);
    expect(groups[0].panel).toBe("血液検査");
    expect(groups[0].rows).toHaveLength(3);
    expect(groupLabResults([])).toEqual([]);
  });

  it("builds a date-ascending numeric series for one item", () => {
    expect(labItemSeries(rows, "γ-GTP")).toEqual([
      { date: "2023-10-12", value: 261 },
      { date: "2024-11-14", value: 263 },
      { date: "2025-02-06", value: 334 },
      { date: "2026-08-20", value: 178 },
    ]);
    expect(labItemSeries(rows, "色調")).toEqual([]);
    expect(labItemSeries(rows, "missing")).toEqual([]);
  });

  it("returns the latest unit for an item", () => {
    expect(labItemUnit(rows, "γ-GTP")).toBe("IU/L");
    expect(labItemUnit(rows, "missing")).toBe("");
    expect(labItemUnit([{ item: "x" }], "x")).toBe("");
  });
});

describe("lab sort branch coverage", () => {
  it("sorts groups regardless of input order", () => {
    const shuffled = [
      { date: "2023-10-12", panel: "血液検査", item: "AST", value: 33, valueNumber: 33, unit: "IU/L" },
      { date: "2026-08-20", panel: "血液検査", item: "AST", value: 26, valueNumber: 26, unit: "IU/L" },
      { date: "2025-02-06", panel: "血液検査", item: "AST", value: 35, valueNumber: 35, unit: "IU/L" },
    ];
    expect(groupLabResults(shuffled).map((g) => g.date)).toEqual(["2026-08-20", "2025-02-06", "2023-10-12"]);
    expect(labItemSeries(shuffled, "AST").map((p) => p.value)).toEqual([33, 35, 26]);
  });
});

describe("featured lab items", () => {
  it("returns series for featured items with at least two points", () => {
    const featured = featuredLabSeries(rows);
    expect(featured.map((f) => f.item)).toEqual(["γ-GTP", "AST"]);
    expect(featured[0].unit).toBe("IU/L");
    expect(featured[0].points).toHaveLength(4);
  });

  it("maps featured items to stable URL slugs", () => {
    expect(featuredLabSlug("血圧")).toBe("blood-pressure");
    expect(featuredLabSlug("γ-GTP")).toBe("gamma-gtp");
    expect(featuredLabSlug("クレアチニン")).toBe("creatinine");
    expect(featuredLabSlug("eGFR")).toBe("egfr");
    expect(featuredLabSlug("missing")).toBe("");
    expect(featuredLabSeries(rows).map((f) => f.slug)).toEqual(["gamma-gtp", "ast"]);
  });

  it("returns an empty list when nothing matches", () => {
    expect(featuredLabSeries([])).toEqual([]);
  });
});

describe("blood pressure entry", () => {
  const bpRows = [
    { date: "2026-06-26", panel: "健康診断", item: "最高血圧", value: 151, valueNumber: 151, unit: "mmHg" },
    { date: "2026-06-26", panel: "健康診断", item: "最低血圧", value: 101, valueNumber: 101, unit: "mmHg" },
    { date: "2026-11-19", panel: "血圧測定", item: "最高血圧", value: 138, valueNumber: 138, unit: "mmHg" },
    { date: "2026-11-19", panel: "血圧測定", item: "最低血圧", value: 91, valueNumber: 91, unit: "mmHg" },
  ];

  it("pairs systolic points with diastolic sub points", () => {
    const entry = bloodPressureEntry(bpRows);
    expect(entry.item).toBe("血圧");
    expect(entry.unit).toBe("mmHg");
    expect(entry.points).toEqual([
      { date: "2026-06-26", value: 151 },
      { date: "2026-11-19", value: 138 },
    ]);
    expect(entry.subPoints).toEqual([
      { date: "2026-06-26", value: 101 },
      { date: "2026-11-19", value: 91 },
    ]);
  });

  it("returns null with fewer than two systolic points", () => {
    expect(bloodPressureEntry([])).toBeNull();
    expect(bloodPressureEntry(bpRows.slice(0, 2))).toBeNull();
  });

  it("puts blood pressure first in the featured list", () => {
    const featured = featuredLabSeries([...rows, ...bpRows]);
    expect(featured.map((f) => f.item)).toEqual(["血圧", "γ-GTP", "AST"]);
  });
});
