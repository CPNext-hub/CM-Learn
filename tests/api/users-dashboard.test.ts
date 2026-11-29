import { beforeAll, expect, test, vi } from "vitest";
import { GET as getDashboard } from "@/app/api/v1/[[...path]]/route";
import { comments, favorites, sheetReactions, sheets } from "@/db/schema";
import * as interactionDb from "@/lib/interaction-db";
import { signUpUser, type TestUser } from "../helpers/auth";
import { cleanDbBeforeAll, testDb } from "../helpers/db";
import { json, params, request } from "../helpers/request";

cleanDbBeforeAll();

let alice: TestUser;
let bob: TestUser;
beforeAll(async () => {
  alice = await signUpUser({ name: "FE2 Day 3 dashboard owner" });
  bob = await signUpUser({ name: "FE2 Day 3 dashboard visitor" });
});

const dashboardParams = () => params({ path: ["users", "me", "dashboard"] });

async function addSheet(title: string, status: "draft" | "published" = "published", viewCount = 0, deletedAt?: Date) {
  const [row] = await testDb().insert(sheets).values({ ownerId: alice.id, title, status, viewCount, deletedAt }).returning({ id: sheets.id });
  return row.id;
}

test("GET /users/me/dashboard requires a session", async () => {
  const res = await getDashboard(request("/api/v1/users/me/dashboard"), dashboardParams());
  expect(res.status).toBe(401);
  expect((await json(res)).error.code).toBe("UNAUTHORIZED");
});

test("GET /users/me/dashboard returns zero summary for a new user", async () => {
  const res = await getDashboard(request("/api/v1/users/me/dashboard", { cookie: alice.cookie }), dashboardParams());
  const { data } = await json(res);
  expect(res.status).toBe(200);
  expect(data).toEqual({
    totalSheets: 0,
    publishedSheets: 0,
    totalViews: 0,
    commentsReceived: 0,
    favoritesReceived: 0,
    likes: 0,
    dislikes: 0,
  });
});

test("GET /users/me/dashboard aggregates only the user's sheet activity", async () => {
  const publishedId = await addSheet("Dashboard published", "published", 11);
  const draftId = await addSheet("Dashboard draft", "draft", 5);
  await addSheet("Dashboard deleted", "published", 100, new Date());
  await testDb().insert(comments).values({ sheetId: publishedId, authorId: bob.id, body: "Helpful sheet" });
  await testDb().insert(favorites).values({ userId: bob.id, sheetId: publishedId });
  await testDb().insert(sheetReactions).values([
    { userId: bob.id, sheetId: publishedId, reaction: "like" },
    { userId: bob.id, sheetId: draftId, reaction: "dislike" },
  ]);

  const res = await getDashboard(request("/api/v1/users/me/dashboard", { cookie: alice.cookie }), dashboardParams());
  const { data } = await json(res);
  expect(res.status).toBe(200);
  expect(data).toEqual({
    totalSheets: 2,
    publishedSheets: 1,
    totalViews: 16,
    commentsReceived: 1,
    favoritesReceived: 1,
    likes: 1,
    dislikes: 1,
  });
});

test("GET /users/me/dashboard returns 500 when the interaction database fails", async () => {
  const dbSpy = vi.spyOn(interactionDb, "getInteractionSql").mockRejectedValueOnce(new Error("simulated DB failure"));
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const res = await getDashboard(request("/api/v1/users/me/dashboard", { cookie: alice.cookie }), dashboardParams());

  expect(res.status).toBe(500);
  expect(errorSpy).toHaveBeenCalled();
  dbSpy.mockRestore();
  errorSpy.mockRestore();
});
