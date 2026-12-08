import { afterEach, describe, expect, test, vi } from "vitest";
import { GET } from "@/app/api/health/route";
import * as dbClient from "@/db/client";

afterEach(() => vi.restoreAllMocks());

describe("GET /api/health", () => {
  test("คืน 200 เมื่อเชื่อมต่อฐานข้อมูลได้", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", database: "up" });
  });

  test("คืน 503 เมื่อเชื่อมต่อฐานข้อมูลไม่ได้", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(dbClient, "getDb").mockReturnValue({
      execute: vi.fn().mockRejectedValue(new Error("db down")),
    } as unknown as dbClient.Database);

    const res = await GET();
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: "error", database: "down" });
  });
});
