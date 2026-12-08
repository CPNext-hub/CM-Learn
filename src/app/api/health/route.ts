import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db/client";

export const dynamic = "force-dynamic";

/** GET /api/health — verifies Next.js server and PostgreSQL connectivity for container healthchecks. */
export async function GET() {
  try {
    await getDb().execute(sql`select 1`);
    return NextResponse.json({ status: "ok", database: "up" }, { status: 200 });
  } catch (error) {
    console.error("[health] database check failed", error);
    return NextResponse.json({ status: "error", database: "down" }, { status: 503 });
  }
}
