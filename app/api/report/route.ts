import { NextResponse } from "next/server";
import { z } from "zod";
import { parseYmd, todayUtc } from "@/lib/calendar";
import { UserError, generateReport } from "@/lib/engine/report";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const Body = z.object({
  address: z.string().min(3).max(200),
  startDate: date,
  endDate: date,
  scope: z.enum(["core", "all"]).default("core"),
  costMethod: z.enum(["fifo", "lifo", "average"]).default("fifo"),
});

export async function POST(request: Request) {
  let body: z.infer<typeof Body>;
  try {
    body = Body.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Send a wallet address, a start date and an end date (YYYY-MM-DD)." }, { status: 400 });
  }
  // The regex lets through dates like 2025-02-30, which Date.parse silently turns into 2 March.
  if (!parseYmd(body.startDate) || !parseYmd(body.endDate)) {
    return NextResponse.json({ error: "Use real calendar dates (YYYY-MM-DD)." }, { status: 400 });
  }
  if (body.endDate > todayUtc()) {
    return NextResponse.json({ error: "The end date cannot be in the future (dates are UTC)." }, { status: 400 });
  }
  if (body.startDate < "2015-07-30") {
    return NextResponse.json({ error: "Ethereum mainnet starts on 2015-07-30." }, { status: 400 });
  }
  try {
    const report = await generateReport(body);
    return NextResponse.json(report);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = err instanceof UserError ? 400 : 502;
    console.error("[report]", message);
    return NextResponse.json({ error: message }, { status });
  }
}
