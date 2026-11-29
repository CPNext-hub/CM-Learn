import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { GET as getProfile, PATCH as patchProfile } from "@/app/api/v1/users/me/route";
import { GET as getMySheets } from "@/app/api/v1/users/me/sheets/route";
import { sheets, user } from "@/db/schema";
import { signUpUser, type TestUser } from "../helpers/auth";
import { cleanDbBeforeAll, testDb } from "../helpers/db";
import { json, request } from "../helpers/request";

cleanDbBeforeAll();

let alice: TestUser;
let bob: TestUser;
beforeAll(async () => {
  alice = await signUpUser({ name: "FE2 Day 3 profile owner" });
  bob = await signUpUser({ name: "FE2 Day 3 other user" });
});

async function addSheet(ownerId: string, title: string, status: "draft" | "published" | "hidden", deletedAt?: Date) {
  const [row] = await testDb().insert(sheets).values({ ownerId, title, status, deletedAt }).returning({ id: sheets.id });
  return row.id;
}

test("GET /users/me requires a session", async () => {
  const res = await getProfile(request("/api/v1/users/me"));
  expect(res.status).toBe(401);
  expect((await json(res)).error.code).toBe("UNAUTHORIZED");
});

test("GET /users/me returns own profile with zero stats", async () => {
  const res = await getProfile(request("/api/v1/users/me", { cookie: alice.cookie }));
  const { data } = await json(res);
  expect(res.status).toBe(200);
  expect(data).toMatchObject({ id: alice.id, name: alice.name, email: alice.email, role: "user" });
  expect(data.stats).toEqual({ sheetCount: 0, publishedCount: 0, totalViews: 0, likeCount: 0 });
});

test("PATCH /users/me requires a session", async () => {
  const res = await patchProfile(request("/api/v1/users/me", { method: "PATCH", json: { name: "Changed" } }));
  expect(res.status).toBe(401);
});

test("PATCH /users/me trims and saves editable profile fields", async () => {
  const res = await patchProfile(
    request("/api/v1/users/me", { method: "PATCH", json: { name: "  Alice FE2  ", bio: "  Profile bio  " }, cookie: alice.cookie }),
  );
  const { data } = await json(res);
  expect(res.status).toBe(200);
  expect(data).toMatchObject({ id: alice.id, name: "Alice FE2", bio: "Profile bio" });
});

test("PATCH /users/me rejects role and email changes", async () => {
  const before = await testDb().select().from(user).where(eq(user.id, alice.id));
  const res = await patchProfile(
    request("/api/v1/users/me", { method: "PATCH", json: { role: "admin", email: "attacker@example.com" }, cookie: alice.cookie }),
  );
  const after = await testDb().select().from(user).where(eq(user.id, alice.id));
  expect(res.status).toBe(400);
  expect(after[0].role).toBe(before[0].role);
  expect(after[0].email).toBe(before[0].email);
});

test("PATCH /users/me rejects an empty update", async () => {
  const res = await patchProfile(request("/api/v1/users/me", { method: "PATCH", json: {}, cookie: alice.cookie }));
  expect(res.status).toBe(400);
  expect((await json(res)).error.code).toBe("VALIDATION_ERROR");
});

test("GET /users/me/sheets lists only this user's non-deleted sheets and filters status", async () => {
  await addSheet(alice.id, "My draft FE2", "draft");
  await addSheet(alice.id, "My published FE2", "published");
  await addSheet(alice.id, "My hidden FE2", "hidden");
  await addSheet(alice.id, "Deleted FE2", "published", new Date());
  await addSheet(bob.id, "Bob's sheet FE2", "published");

  const allRes = await getMySheets(request("/api/v1/users/me/sheets", { cookie: alice.cookie }));
  const all = await json(allRes);
  const publishedRes = await getMySheets(request("/api/v1/users/me/sheets?status=published", { cookie: alice.cookie }));
  const published = await json(publishedRes);

  expect(allRes.status).toBe(200);
  expect(all.data.map((item: { title: string }) => item.title).sort()).toEqual(
    ["My draft FE2", "My hidden FE2", "My published FE2"].sort(),
  );
  expect(published.data.map((item: { title: string }) => item.title)).toEqual(["My published FE2"]);
});

test("GET /users/me/sheets rejects an invalid status", async () => {
  const res = await getMySheets(request("/api/v1/users/me/sheets?status=deleted", { cookie: alice.cookie }));
  expect(res.status).toBe(400);
  expect((await json(res)).error.code).toBe("VALIDATION_ERROR");
});
