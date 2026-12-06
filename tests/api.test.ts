import { describe, expect, it } from "vitest";
import { POST } from "@/app/api/report/route";
import { addDays, todayUtc } from "@/lib/calendar";

const call = (startDate: string, endDate: string) =>
  POST(new Request("http://x/api/report", { method: "POST", body: JSON.stringify({ address: "0x0", startDate, endDate }) }));

describe("report API date validation", () => {
  it("rejects dates that do not exist instead of shifting them", async () => {
    const res = await call("2025-02-30", "2025-03-31");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/real calendar dates/);
  });

  it("rejects an end date in the future", async () => {
    const res = await call("2025-01-01", addDays(todayUtc(), 2));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/future/);
  });
});
