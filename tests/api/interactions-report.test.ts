import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, test, vi } from "vitest";
import {
    POST as postInteraction,
} from "@/app/api/v1/[[...path]]/route";
import { reports } from "@/db/schema";
import { signUpUser, type TestUser } from "../helpers/auth";
import { cleanDbBeforeAll, lookups, testDb } from "../helpers/db";
import { pdfFile, sheetForm } from "../helpers/files";
import { json, params, request } from "../helpers/request";
import { POST as createSheet } from "@/app/api/v1/sheets/route";

cleanDbBeforeAll();

let alice: TestUser;
let bob: TestUser;
let publishedSheetId: string;
let draftSheetId: string;

async function createTestSheet(
    owner: TestUser,
    status: "draft" | "published" = "published",
) {
    const { subjects } = await lookups();

    const form = sheetForm({
        title: `Report test ${crypto.randomUUID()}`,
        subjectId: subjects[0]?.id,
        status,
        ...(status === "published" ? { file: pdfFile() } : {}),
    });

    const res = await createSheet(
        request("/api/v1/sheets", {
            method: "POST",
            form,
            cookie: owner.cookie,
        }),
    );

    expect(res.status).toBe(201);
    const { data } = await json<{ data: { id: string } }>(res);

    return data.id;
}

describe("Reports API", () => {
    beforeAll(async () => {
        alice = await signUpUser({ name: "Alice Reports" });
        bob = await signUpUser({ name: "Bob Reports" });

        publishedSheetId = await createTestSheet(alice, "published");
        draftSheetId = await createTestSheet(alice, "draft");
    });

    test("POST /sheets/:id/reports without login returns 401", async () => {
        const res = await postInteraction(
            request(`/api/v1/sheets/${publishedSheetId}/reports`, {
                method: "POST",
                json: { reason: "spam" },
            }),
            params({ path: ["sheets", publishedSheetId, "reports"] }),
        );

        expect(res.status).toBe(401);
        expect((await json(res)).error.code).toBe("UNAUTHORIZED");
    });

    test("POST /sheets/:id/reports with invalid reason returns 400", async () => {
        const res = await postInteraction(
            request(`/api/v1/sheets/${publishedSheetId}/reports`, {
                method: "POST",
                cookie: bob.cookie,
                json: { reason: "invalid" },
            }),
            params({ path: ["sheets", publishedSheetId, "reports"] }),
        );

        expect(res.status).toBe(400);
        expect((await json(res)).error.code).toBe("VALIDATION_ERROR");
    });

    test("POST /sheets/:id/reports twice returns 409", async () => {
        const sendReport = () =>
            postInteraction(
                request(`/api/v1/sheets/${publishedSheetId}/reports`, {
                    method: "POST",
                    cookie: bob.cookie,
                    json: { reason: "spam" },
                }),
                params({ path: ["sheets", publishedSheetId, "reports"] }),
            );

        const first = await sendReport();
        const second = await sendReport();

        expect(first.status).toBe(201);
        expect(second.status).toBe(409);
        expect((await json(second)).error.code).toBe("CONFLICT");

        const rows = await testDb()
            .select()
            .from(reports)
            .where(eq(reports.reporterId, bob.id));

        expect(rows.filter((row) => row.sheetId === publishedSheetId)).toHaveLength(1);
    });

    test("POST /sheets/:id/reports for an invisible draft returns 404", async () => {
        const res = await postInteraction(
            request(`/api/v1/sheets/${draftSheetId}/reports`, {
                method: "POST",
                cookie: bob.cookie,
                json: { reason: "spam" },
            }),
            params({ path: ["sheets", draftSheetId, "reports"] }),
        );

        expect(res.status).toBe(404);
        expect((await json(res)).error.code).toBe("NOT_FOUND");
    });

    test("POST /sheets/:id/reports with invalid UUID returns 404", async () => {
        const invalidId = "not-a-uuid";

        const res = await postInteraction(
            request(`/api/v1/sheets/${invalidId}/reports`, {
                method: "POST",
                cookie: bob.cookie,
                json: { reason: "spam" },
            }),
            params({ path: ["sheets", invalidId, "reports"] }),
        );

        expect(res.status).toBe(404);
        expect((await json(res)).error.code).toBe("NOT_FOUND");
    });

    test("POST /sheets/:id/reports with empty details succeeds", async () => {
        const res = await postInteraction(
            request(`/api/v1/sheets/${publishedSheetId}/reports`, {
                method: "POST",
                cookie: alice.cookie,
                json: {
                    reason: "other",
                    details: "",
                },
            }),
            params({ path: ["sheets", publishedSheetId, "reports"] }),
        );

        expect(res.status).toBe(201);

        const { data } = await json<{
            data: {
                reporterId: string;
                sheetId: string;
                reason: string;
                details: string | null;
                status: string;
            };
        }>(res);

        expect(data).toMatchObject({
            reporterId: alice.id,
            sheetId: publishedSheetId,
            reason: "other",
            details: null,
            status: "open",
        });
    });

    // Line 193: a DB error that is NOT a duplicate (23505) must surface as 500, not 409.
    // Postgres rejects the NUL character in text (code 22021), so no mock is needed.
    test("POST /sheets/:id/reports with a non-duplicate DB error returns 500 and saves nothing", async () => {
        const carol = await signUpUser({ name: "Carol Reports" });
        const log = vi.spyOn(console, "error").mockImplementation(() => {});

        try {
            const res = await postInteraction(
                request(`/api/v1/sheets/${publishedSheetId}/reports`, {
                    method: "POST",
                    cookie: carol.cookie,
                    json: { reason: "spam", details: "a\u0000b" },
                }),
                params({ path: ["sheets", publishedSheetId, "reports"] }),
            );

            expect(res.status).toBe(500);
            expect((await json(res)).error).toEqual({ code: "INTERNAL_ERROR", message: "Internal server error." });
            expect(log).toHaveBeenCalledOnce();
            expect((log.mock.calls[0][1] as { code?: string }).code).toBe("22021");
        } finally {
            log.mockRestore();
        }

        const rows = await testDb().select().from(reports).where(eq(reports.reporterId, carol.id));
        expect(rows).toHaveLength(0);
    });
});