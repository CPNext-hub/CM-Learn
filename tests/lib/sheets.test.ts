import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, test } from "vitest";

import {
    getOwnedSheet,
    getVisibleSheet,
    getSheetDtos,
    latestFiles,
    listSheets,
    parseSheetInput,
    readSheetBody,
    searchCondition,
    toSheetDto,
    TITLE_MAX,
    DESCRIPTION_MAX,
} from "@/lib/sheets";

import { ApiError } from "@/lib/api";
import { categories, sheetFiles, sheets, SHEET_STATUSES } from "@/db/schema";

import { signUpUser, type TestUser } from "../helpers/auth";
import { cleanDbBeforeAll, lookups, testDb } from "../helpers/db";

cleanDbBeforeAll();

let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
    alice = await signUpUser({ name: "Alice" });
    bob = await signUpUser({ name: "Bob" });
});

// Helper: create a real sheet in PostgreSQL.
async function createSheet(
    ownerId: string,
    options: {
        title?: string;
        description?: string | null;
        status?: "draft" | "published" | "hidden";
        viewCount?: number;
        deletedAt?: Date | null;
    } = {},
) {
    const [sheet] = await testDb()
        .insert(sheets)
        .values({
            ownerId,
            title: options.title ?? "Test Sheet",
            description: options.description ?? null,
            status: options.status ?? "draft",
            viewCount: options.viewCount ?? 0,
            deletedAt: options.deletedAt ?? null,
        })
        .returning();

    return sheet;
}

describe("latestFiles()", () => {
    test("returns an empty Map when there are no sheet IDs", async () => {
        const result = await latestFiles([]);

        expect(result).toBeInstanceOf(Map);
        expect(result.size).toBe(0);
    });

    test("returns the latest original file for each sheet", async () => {
        const sheet = await createSheet(alice.id);

        await testDb().insert(sheetFiles).values([
            {
                sheetId: sheet.id,
                versionNo: 1,
                assetType: "original",
                storageKey: `test/${sheet.id}/v1.pdf`,
                mimeType: "application/pdf",
                sizeBytes: 100,
            },
            {
                sheetId: sheet.id,
                versionNo: 2,
                assetType: "original",
                storageKey: `test/${sheet.id}/v2.pdf`,
                mimeType: "application/pdf",
                sizeBytes: 200,
            },
            {
                sheetId: sheet.id,
                versionNo: 2,
                assetType: "preview",
                storageKey: `test/${sheet.id}/preview.pdf`,
                mimeType: "application/pdf",
                sizeBytes: 50,
            },
        ]);

        const result = await latestFiles([sheet.id]);

        expect(result.get(sheet.id)).toMatchObject({
            versionNo: 2,
            sizeBytes: 200,
            storageKey: `test/${sheet.id}/v2.pdf`,
        });
    });
});

describe("toSheetDto()", () => {
    test("returns a DTO without exposing storageKey", async () => {
        const sheet = await createSheet(alice.id, {
            title: "DTO Test",
            status: "published",
        });

        await testDb().insert(sheetFiles).values({
            sheetId: sheet.id,
            versionNo: 1,
            assetType: "original",
            storageKey: `private/${sheet.id}.pdf`,
            mimeType: "application/pdf",
            sizeBytes: 500,
        });

        // listSheets uses toSheetDto internally.
        const result = await listSheets({
            where: eq(sheets.id, sheet.id),
            sort: "newest",
            limit: 10,
            offset: 0,
        });

        expect(result.items).toHaveLength(1);
        expect(result.items[0]).toMatchObject({
            id: sheet.id,
            title: "DTO Test",
            status: "published",
            file: {
                mimeType: "application/pdf",
                sizeBytes: 500,
                versionNo: 1,
            },
            downloadUrl: `/api/v1/sheets/${sheet.id}/download`,
        });

        expect(result.items[0]).not.toHaveProperty("storageKey");
        expect(result.items[0].file).not.toHaveProperty("storageKey");
    });

    test("returns null file and URLs when the sheet has no file", async () => {
        const sheet = await createSheet(alice.id);

        const result = await listSheets({
            where: eq(sheets.id, sheet.id),
            sort: "newest",
            limit: 10,
            offset: 0,
        });

        expect(result.items[0].file).toBeNull();
        expect(result.items[0].downloadUrl).toBeNull();
        expect(result.items[0].previewUrl).toBeNull();
    });
});

describe("listSheets()", () => {
    test("returns items and total count", async () => {
        const first = await createSheet(alice.id, { title: "List Test 1" });
        const second = await createSheet(alice.id, { title: "List Test 2" });

        const result = await listSheets({
            where: undefined,
            sort: "newest",
            limit: 100,
            offset: 0,
        });

        expect(result.total).toBeGreaterThanOrEqual(2);
        expect(result.items.map((item) => item.id)).toContain(first.id);
        expect(result.items.map((item) => item.id)).toContain(second.id);
    });

    test("supports pagination", async () => {
        await createSheet(alice.id, { title: "Page Test 1" });
        await createSheet(alice.id, { title: "Page Test 2" });

        const result = await listSheets({
            where: undefined,
            sort: "newest",
            limit: 1,
            offset: 0,
        });

        expect(result.items).toHaveLength(1);
        expect(result.total).toBeGreaterThanOrEqual(2);
    });

    test("supports popular sorting", async () => {
        const low = await createSheet(alice.id, {
            title: "Less Popular",
            viewCount: 1,
        });
        const high = await createSheet(alice.id, {
            title: "More Popular",
            viewCount: 100,
        });

        const result = await listSheets({
            where: undefined,
            sort: "popular",
            limit: 100,
            offset: 0,
        });

        const ids = result.items.map((item) => item.id);

        expect(ids.indexOf(high.id)).toBeLessThan(ids.indexOf(low.id));
    });
});

describe("getSheetDtos()", () => {
    test("returns an empty Map for an empty ID list", async () => {
        const result = await getSheetDtos([]);

        expect(result).toBeInstanceOf(Map);
        expect(result.size).toBe(0);
    });

    test("returns DTOs indexed by sheet ID", async () => {
        const first = await createSheet(alice.id, { title: "DTO First" });
        const second = await createSheet(alice.id, { title: "DTO Second" });

        const result = await getSheetDtos([first.id, second.id]);

        expect(result.size).toBe(2);
        expect(result.get(first.id)?.title).toBe("DTO First");
        expect(result.get(second.id)?.title).toBe("DTO Second");
    });
});

describe("searchCondition()", () => {
    test("finds sheets by title", async () => {
        const sheet = await createSheet(alice.id, {
            title: "UniqueCalculusTitle",
        });

        const result = await listSheets({
            where: searchCondition("UniqueCalculusTitle"),
            sort: "newest",
            limit: 20,
            offset: 0,
        });

        expect(result.items.map((item) => item.id)).toContain(sheet.id);
    });

    test("finds sheets by description", async () => {
        const sheet = await createSheet(alice.id, {
            title: "Description Search",
            description: "UniquePhysicsDescription",
        });

        const result = await listSheets({
            where: searchCondition("UniquePhysicsDescription"),
            sort: "newest",
            limit: 20,
            offset: 0,
        });

        expect(result.items.map((item) => item.id)).toContain(sheet.id);
    });

    test("escapes LIKE wildcard characters", async () => {
        const sheet = await createSheet(alice.id, {
            title: "Literal 100% Result",
        });

        const result = await listSheets({
            where: searchCondition("100%"),
            sort: "newest",
            limit: 20,
            offset: 0,
        });

        expect(result.items.map((item) => item.id)).toContain(sheet.id);
    });
});

describe("getVisibleSheet()", () => {
    test("allows anyone to view a published sheet", async () => {
        const sheet = await createSheet(alice.id, { status: "published" });

        const result = await getVisibleSheet(sheet.id, null);

        expect(result.isOwner).toBe(false);
        expect(result.row.sheet.id).toBe(sheet.id);
    });

    test("allows the owner to view their own draft", async () => {
        const sheet = await createSheet(alice.id, { status: "draft" });

        const result = await getVisibleSheet(sheet.id, {
            id: alice.id,
            name: alice.name,
            role: "user",
        });

        expect(result.isOwner).toBe(true);
        expect(result.row.sheet.id).toBe(sheet.id);
    });

    test("hides another user's draft with NOT_FOUND", async () => {
        const sheet = await createSheet(alice.id, { status: "draft" });

        await expect(
            getVisibleSheet(sheet.id, {
                id: bob.id,
                name: bob.name,
                role: "user",
            }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    test("returns NOT_FOUND for a deleted sheet", async () => {
        const sheet = await createSheet(alice.id, {
            status: "published",
            deletedAt: new Date(),
        });

        await expect(getVisibleSheet(sheet.id, null)).rejects.toMatchObject({
            code: "NOT_FOUND",
        });
    });
});

describe("getOwnedSheet()", () => {
    test("allows the owner to access their sheet", async () => {
        const sheet = await createSheet(alice.id);

        const result = await getOwnedSheet(sheet.id, {
            id: alice.id,
            name: alice.name,
            role: "user",
        });

        expect(result.sheet.id).toBe(sheet.id);
    });

    test("returns FORBIDDEN when another user edits a published sheet", async () => {
        const sheet = await createSheet(alice.id, { status: "published" });

        await expect(
            getOwnedSheet(sheet.id, {
                id: bob.id,
                name: bob.name,
                role: "user",
            }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    test("returns NOT_FOUND for another user's draft", async () => {
        const sheet = await createSheet(alice.id, { status: "draft" });

        await expect(
            getOwnedSheet(sheet.id, {
                id: bob.id,
                name: bob.name,
                role: "user",
            }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });

    test("returns NOT_FOUND for a deleted sheet", async () => {
        const sheet = await createSheet(alice.id, {
            deletedAt: new Date(),
        });

        await expect(
            getOwnedSheet(sheet.id, {
                id: alice.id,
                name: alice.name,
                role: "user",
            }),
        ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
});

describe("parseSheetInput()", () => {
    test("accepts valid input and trims text", async () => {
        const { subjects, categories: categoryRows } = await lookups();

        const result = await parseSheetInput(
            {
                title: "  My Test Sheet  ",
                description: "  A test description  ",
                subjectId: subjects[0].id,
                categoryId: categoryRows[0].id,
                status: "published",
            },
            {
                requireTitle: true,
                allowedStatuses: SHEET_STATUSES,
            },
        );

        expect(result).toMatchObject({
            title: "My Test Sheet",
            description: "A test description",
            subjectId: subjects[0].id,
            categoryId: categoryRows[0].id,
            status: "published",
        });
    });

    test("converts an empty description to null", async () => {
        const result = await parseSheetInput(
            { title: "Test", description: "   " },
            {
                requireTitle: true,
                allowedStatuses: SHEET_STATUSES,
            },
        );

        expect(result.description).toBeNull();
    });

    test("rejects a missing required title", async () => {
        await expect(
            parseSheetInput(
                {},
                {
                    requireTitle: true,
                    allowedStatuses: SHEET_STATUSES,
                },
            ),
        ).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("rejects a title exceeding the maximum length", async () => {
        await expect(
            parseSheetInput(
                { title: "A".repeat(TITLE_MAX + 1) },
                {
                    requireTitle: true,
                    allowedStatuses: SHEET_STATUSES,
                },
            ),
        ).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("rejects a description exceeding the maximum length", async () => {
        await expect(
            parseSheetInput(
                {
                    title: "Valid title",
                    description: "A".repeat(DESCRIPTION_MAX + 1),
                },
                {
                    requireTitle: true,
                    allowedStatuses: SHEET_STATUSES,
                },
            ),
        ).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("rejects an invalid subject UUID", async () => {
        await expect(
            parseSheetInput(
                { title: "Valid title", subjectId: "invalid-id" },
                {
                    requireTitle: true,
                    allowedStatuses: SHEET_STATUSES,
                },
            ),
        ).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("rejects a subject ID that does not exist", async () => {
        await expect(
            parseSheetInput(
                {
                    title: "Valid title",
                    subjectId: "00000000-0000-4000-8000-000000000001",
                },
                {
                    requireTitle: true,
                    allowedStatuses: SHEET_STATUSES,
                },
            ),
        ).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("rejects an invalid status", async () => {
        await expect(
            parseSheetInput(
                { title: "Valid title", status: "invalid-status" },
                {
                    requireTitle: true,
                    allowedStatuses: SHEET_STATUSES,
                },
            ),
        ).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("rejects a non-string title", async () => {
        await expect(
            parseSheetInput(
                { title: 123 },
                {
                    requireTitle: true,
                    allowedStatuses: SHEET_STATUSES,
                },
            ),
        ).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("allows a missing title when requireTitle is false", async () => {
        const result = await parseSheetInput(
            {},
            {
                requireTitle: false,
                allowedStatuses: SHEET_STATUSES,
            },
        );

        expect(result).toEqual({});
    });

    test("rejects a null title even when requireTitle is false", async () => {
        await expect(
            parseSheetInput(
                { title: null },
                {
                    requireTitle: false,
                    allowedStatuses: SHEET_STATUSES,
                },
            ),
        ).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("allows clearing subjectId with null", async () => {
        const result = await parseSheetInput(
            { title: "Valid title", subjectId: null },
            {
                requireTitle: true,
                allowedStatuses: SHEET_STATUSES,
            },
        );

        expect(result.subjectId).toBeNull();
    });

    test("rejects a category ID that does not exist", async () => {
        await expect(
            parseSheetInput(
                {
                    title: "Valid title",
                    categoryId: "00000000-0000-4000-8000-000000000001",
                },
                {
                    requireTitle: true,
                    allowedStatuses: SHEET_STATUSES,
                },
            ),
        ).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("rejects a status not included in allowedStatuses", async () => {
        await expect(
            parseSheetInput(
                { title: "Valid title", status: "published" },
                {
                    requireTitle: true,
                    allowedStatuses: ["draft"],
                },
            ),
        ).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("ignores an empty status", async () => {
        const result = await parseSheetInput(
            { title: "Valid title", status: "   " },
            {
                requireTitle: true,
                allowedStatuses: SHEET_STATUSES,
            },
        );

        expect(result).not.toHaveProperty("status");
    });

});

describe("readSheetBody()", () => {
    test("reads JSON request bodies", async () => {
        const request = new Request("http://localhost/api/v1/sheets", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: "JSON Sheet" }),
        });

        const result = await readSheetBody(request);

        expect(result.fields).toEqual({ title: "JSON Sheet" });
        expect(result.file).toBeNull();
    });

    test("reads multipart form data", async () => {
        const form = new FormData();
        form.set("title", "Multipart Sheet");
        form.set("file", new File(["test pdf"], "test.pdf", {
            type: "application/pdf",
        }));

        const request = new Request("http://localhost/api/v1/sheets", {
            method: "POST",
            body: form,
        });

        const result = await readSheetBody(request);

        expect(result.fields.title).toBe("Multipart Sheet");
        expect(result.file).toBeInstanceOf(File);
        expect(result.file?.name).toBe("test.pdf");
    });

    test("rejects unsupported content types", async () => {
        const request = new Request("http://localhost/api/v1/sheets", {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: "invalid",
        });

        await expect(readSheetBody(request)).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

    test("rejects a request without content-type", async () => {
        const request = new Request("http://localhost/api/sheets", {
            method: "POST",
        });

        await expect(readSheetBody(request)).rejects.toMatchObject({
            code: "VALIDATION_ERROR",
        });
    });

});