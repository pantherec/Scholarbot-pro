import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchScholarshipsFromSupabase, fetchCatalogFromRoute, mapScholarshipRow } from "../api.js";

const ROW = { id: 1, name: "A", criteria: null, link: null, deadline: null, amount: null, need_based: "Y", country: null, state: null, link_status: null, link_verified_at: null };
const ok = (json, status = 200) => ({ ok: status < 300, status, json: async () => json });

afterEach(() => vi.unstubAllGlobals());

describe("catalog fetch", () => {
  it("uses /api/catalog and maps rows identically to the direct path", async () => {
    const f = vi.fn(async () => ok({ rows: [ROW], count: 1, generatedAt: "x" }));
    vi.stubGlobal("fetch", f);
    const out = await fetchScholarshipsFromSupabase();
    expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0][0]).toBe("/api/catalog");
    expect(out).toEqual([mapScholarshipRow(ROW)]);
    expect(out[0]).toMatchObject({ deadline: "Varies", amount: "Varies", country: "US", needBased: "Y" });
  });
  it("falls back to Supabase REST on a non-2xx route", async () => {
    const f = vi.fn(async (url) => (String(url).startsWith("/api/catalog") ? ok({}, 502) : ok([ROW])));
    vi.stubGlobal("fetch", f);
    const out = await fetchScholarshipsFromSupabase();
    expect(out).toEqual([mapScholarshipRow(ROW)]);
    expect(String(f.mock.calls[1][0])).toContain("/rest/v1/scholarships");
  });
  it("falls back on a network error and on an empty route body", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url) => { if (String(url) === "/api/catalog") throw new Error("down"); return ok([ROW]); }));
    expect(await fetchScholarshipsFromSupabase()).toHaveLength(1);
    vi.stubGlobal("fetch", vi.fn(async () => ok({ rows: [] })));
    expect(await fetchCatalogFromRoute()).toBeNull();
  });
});

import { addedByQuarter, newListingsHeadline, quarterOf } from "../catalogStats.js";
import { mapScholarshipRow } from "../api.js";
import { CATALOG_COLUMNS } from "../../../api/catalog.js";

describe("new listings by quarter", () => {
  const rows = [
    { addedAt: "2026-11-14T16:16:16+00:00" }, { addedAt: "2026-11-14T16:16:16+00:00" },
    { addedAt: "2026-12-12T20:40:00+00:00" },
    { addedAt: "2027-01-05T10:00:00+00:00" },
    { addedAt: null }, {},             // in the catalog before the date was recorded: never counted
  ];
  it("groups by calendar quarter, newest first, and ignores listings with no date", () => {
    const a = addedByQuarter(rows, new Date("2027-02-01T12:00:00Z"));
    expect(a.list.map((q) => [q.label, q.count])).toEqual([["Q1 2027", 1], ["Q4 2026", 3]]);
    expect(a.thisQuarter).toBe(1);
    expect(a.since.toISOString().slice(0, 10)).toBe("2026-11-14");
  });
  it("labels quarters by UTC month", () => {
    expect(quarterOf("2026-12-31T23:00:00Z").label).toBe("Q4 2026");
    expect(quarterOf("2027-01-01T00:00:00Z").label).toBe("Q1 2027");
    expect(quarterOf("nope")).toBeNull();
  });
  it("falls back to the latest quarter that had listings, never a bare zero", () => {
    expect(newListingsHeadline(addedByQuarter(rows, new Date("2026-12-20T00:00:00Z")))).toMatchObject({ count: 3, label: "Q4 2026", thisQuarter: true });
    expect(newListingsHeadline(addedByQuarter(rows.slice(0, 3), new Date("2027-04-02T00:00:00Z")))).toMatchObject({ count: 3, label: "Q4 2026", thisQuarter: false });
    expect(newListingsHeadline(addedByQuarter([{}], new Date()))).toBeNull();
  });
  it("is read from the catalog route and mapped onto each row", () => {
    expect(CATALOG_COLUMNS.split(",")).toContain("added_at");
    expect(mapScholarshipRow({ id: "x", name: "n", added_at: "2026-11-14T16:16:16+00:00" }).addedAt).toBe("2026-11-14T16:16:16+00:00");
    expect(mapScholarshipRow({ id: "x", name: "n" }).addedAt).toBeNull();
  });
});
