import { describe, expect, it } from "vitest";
import { addDays, addMonths, clampDate, displayDate, formatYmd, longDate, monthGrid, parseYmd, weekday } from "@/lib/calendar";

describe("calendar helpers", () => {
  it("parses and formats YYYY-MM-DD, rejecting invalid dates", () => {
    expect(formatYmd(parseYmd("2025-01-09")!)).toBe("2025-01-09");
    expect(parseYmd("2025-02-30")).toBeNull();
    expect(parseYmd("2025-1-9")).toBeNull();
  });

  it("builds a 6-week grid starting on Monday", () => {
    const grid = monthGrid(2025, 0); // January 2025 starts on a Wednesday
    expect(grid).toHaveLength(42);
    expect(grid[0]).toEqual({ date: "2024-12-30", inMonth: false });
    expect(grid[2]).toEqual({ date: "2025-01-01", inMonth: true });
    expect(grid.filter((d) => d.inMonth)).toHaveLength(31);
    expect(weekday(grid[0].date)).toBe(0);
  });

  it("handles leap years", () => {
    expect(monthGrid(2024, 1).filter((d) => d.inMonth)).toHaveLength(29);
    expect(monthGrid(2025, 1).filter((d) => d.inMonth)).toHaveLength(28);
  });

  it("rolls over days, months and years", () => {
    expect(addDays("2024-12-31", 1)).toBe("2025-01-01");
    expect(addDays("2025-03-01", -1)).toBe("2025-02-28");
    expect(addMonths("2025-01-31", 1)).toBe("2025-02-28");
    expect(addMonths("2025-01-15", -1)).toBe("2024-12-15");
    expect(addMonths("2024-02-29", 12)).toBe("2025-02-28");
  });

  it("clamps to the allowed range", () => {
    expect(clampDate("2015-01-01", "2015-07-30", "2025-12-31")).toBe("2015-07-30");
    expect(clampDate("2030-01-01", "2015-07-30", "2025-12-31")).toBe("2025-12-31");
    expect(clampDate("2020-05-05", "2015-07-30", "2025-12-31")).toBe("2020-05-05");
  });

  it("formats dates for display and screen readers", () => {
    expect(displayDate("2025-01-01")).toBe("1 Jan 2025");
    expect(longDate("2025-01-01")).toBe("Wednesday, 1 January 2025");
  });
});
