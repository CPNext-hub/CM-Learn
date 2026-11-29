import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, test } from "vitest";
import {
    DELETE as deleteInteraction,
    GET as getInteraction,
    POST as postInteraction,
} from "@/app/api/v1/[[...path]]/route";
import { favorites, sheets } from "@/db/schema";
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
        title: `Favorite test ${crypto.randomUUID()}`,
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

describe("Favorites API", () => {
    beforeAll(async () => {
        alice = await signUpUser({ name: "Alice Favorites" });
        bob = await signUpUser({ name: "Bob Favorites" });

        publishedSheetId = await createTestSheet(alice, "published");
        draftSheetId = await createTestSheet(alice, "draft");
    });

    test("GET /favorites returns the user's favorite sheets", async () => {
        await testDb()
            .insert(favorites)
            .values({ userId: bob.id, sheetId: publishedSheetId });

        const res = await getInteraction(
            request("/api/v1/favorites", { cookie: bob.cookie }),
            params({ path: ["favorites"] }),
        );

        expect(res.status).toBe(200);

        const { data } = await json<{ data: Array<{ id: string; ownerId: string }> }>(res);

        expect(data).toHaveLength(1);
        expect(data[0]).toMatchObject({
            id: publishedSheetId,
            ownerId: alice.id,
        });
    });

    test("GET /favorites without login returns 401", async () => {
        const res = await getInteraction(
            request("/api/v1/favorites"),
            params({ path: ["favorites"] }),
        );

        expect(res.status).toBe(401);
        expect((await json(res)).error.code).toBe("UNAUTHORIZED");
    });

    test("POST /favorites/:sheetId adds a favorite", async () => {
        const res = await postInteraction(
            request(`/api/v1/favorites/${publishedSheetId}`, {
                method: "POST",
                cookie: bob.cookie,
            }),
            params({ path: ["favorites", publishedSheetId] }),
        );

        expect(res.status).toBe(201);
        expect((await json(res)).data).toMatchObject({
            sheetId: publishedSheetId,
            favorited: true,
        });

        const rows = await testDb()
            .select()
            .from(favorites)
            .where(eq(favorites.userId, bob.id));

        expect(rows.some((row) => row.sheetId === publishedSheetId)).toBe(true);
    });

    test("POST /favorites/:sheetId without login returns 401", async () => {
        const res = await postInteraction(
            request(`/api/v1/favorites/${publishedSheetId}`, {
                method: "POST",
            }),
            params({ path: ["favorites", publishedSheetId] }),
        );

        expect(res.status).toBe(401);
    });

    test("POST /favorites/:sheetId for an invisible draft returns 404", async () => {
        const res = await postInteraction(
            request(`/api/v1/favorites/${draftSheetId}`, {
                method: "POST",
                cookie: bob.cookie,
            }),
            params({ path: ["favorites", draftSheetId] }),
        );

        expect(res.status).toBe(404);
        expect((await json(res)).error.code).toBe("NOT_FOUND");
    });

    test("POST /favorites/:sheetId twice does not create duplicates", async () => {
        const sendFavorite = () =>
            postInteraction(
                request(`/api/v1/favorites/${publishedSheetId}`, {
                    method: "POST",
                    cookie: bob.cookie,
                }),
                params({ path: ["favorites", publishedSheetId] }),
            );

        const first = await sendFavorite();
        const second = await sendFavorite();

        expect(first.status).toBe(201);
        expect(second.status).toBe(201);

        const rows = await testDb()
            .select()
            .from(favorites)
            .where(eq(favorites.userId, bob.id));

        expect(rows.filter((row) => row.sheetId === publishedSheetId)).toHaveLength(1);
    });

    test("DELETE /favorites/:sheetId removes a favorite", async () => {
        await testDb()
            .insert(favorites)
            .values({ userId: bob.id, sheetId: publishedSheetId })
            .onConflictDoNothing();

        const res = await deleteInteraction(
            request(`/api/v1/favorites/${publishedSheetId}`, {
                method: "DELETE",
                cookie: bob.cookie,
            }),
            params({ path: ["favorites", publishedSheetId] }),
        );

        expect(res.status).toBe(200);
        expect((await json(res)).data).toMatchObject({
            sheetId: publishedSheetId,
            favorited: false,
        });

        const rows = await testDb()
            .select()
            .from(favorites)
            .where(eq(favorites.userId, bob.id));

        expect(rows.some((row) => row.sheetId === publishedSheetId)).toBe(false);
    });

    test("invalid UUID returns 404", async () => {
        const res = await postInteraction(
            request("/api/v1/favorites/not-a-uuid", {
                method: "POST",
                cookie: bob.cookie,
            }),
            params({ path: ["favorites", "not-a-uuid"] }),
        );

        expect(res.status).toBe(404);
        expect((await json(res)).error.code).toBe("NOT_FOUND");
    });
});