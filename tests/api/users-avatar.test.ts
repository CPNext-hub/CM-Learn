import { readdir } from "node:fs/promises";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { beforeAll, expect, test, vi } from "vitest";
import { GET as getPublicAvatar } from "@/app/api/v1/users/[id]/avatar/route";
import { POST as uploadAvatar } from "@/app/api/v1/users/me/avatar/route";
import { user } from "@/db/schema";
import { AVATAR_MAX_BYTES, openFile } from "@/lib/storage";
import { avatarKeyFromImage } from "@/lib/users";
import { signUpUser, type TestUser } from "../helpers/auth";
import { cleanDbBeforeAll, testDb } from "../helpers/db";
import { file, gifBytes, pdfFile, pngFile } from "../helpers/files";
import { json, params, request } from "../helpers/request";

cleanDbBeforeAll();

let alice: TestUser;
let bob: TestUser;
beforeAll(async () => {
  alice = await signUpUser({ name: "FE2 Day 3 avatar owner" });
  bob = await signUpUser({ name: "FE2 Day 3 no avatar" });
});

test("POST /users/me/avatar requires a session", async () => {
  const form = new FormData();
  form.append("file", pngFile());
  const res = await uploadAvatar(request("/api/v1/users/me/avatar", { method: "POST", form }));
  expect(res.status).toBe(401);
});

test("POST /users/me/avatar requires a file", async () => {
  const res = await uploadAvatar(request("/api/v1/users/me/avatar", { method: "POST", form: new FormData(), cookie: alice.cookie }));
  expect(res.status).toBe(400);
  expect((await json(res)).error.code).toBe("VALIDATION_ERROR");
});

test("POST /users/me/avatar rejects GIF and non-image PDF content", async () => {
  for (const invalid of [file(gifBytes(), "avatar.gif", "image/gif"), pdfFile("avatar.pdf")]) {
    const form = new FormData();
    form.append("file", invalid);
    const res = await uploadAvatar(request("/api/v1/users/me/avatar", { method: "POST", form, cookie: alice.cookie }));
    expect(res.status).toBe(415);
    expect((await json(res)).error.code).toBe("UNSUPPORTED_FILE_TYPE");
  }
});

test("POST /users/me/avatar rejects an image over 2 MB", async () => {
  const tooLarge = file(new Uint8Array(AVATAR_MAX_BYTES + 1), "large.png", "image/png");
  const form = new FormData();
  form.append("file", tooLarge);
  const res = await uploadAvatar(request("/api/v1/users/me/avatar", { method: "POST", form, cookie: alice.cookie }));
  expect(res.status).toBe(413);
  expect((await json(res)).error.code).toBe("FILE_TOO_LARGE");
});

test("uploading PNG updates profile and public avatar route serves image bytes", async () => {
  const form = new FormData();
  form.append("file", pngFile());
  const upload = await uploadAvatar(request("/api/v1/users/me/avatar", { method: "POST", form, cookie: alice.cookie }));
  const { data } = await json(upload);
  const avatar = await getPublicAvatar(request(data.image), params({ id: alice.id }));

  expect(upload.status).toBe(200);
  expect(data.image).toMatch(new RegExp(`^/api/v1/users/${alice.id}/avatar\\?v=[0-9a-f-]+\\.png$`));
  expect(avatar.status).toBe(200);
  expect(avatar.headers.get("content-type")).toBe("image/png");
  expect(avatar.headers.get("cache-control")).toBe("public, max-age=86400");
  expect(avatar.headers.get("x-content-type-options")).toBe("nosniff");
  expect((await avatar.arrayBuffer()).byteLength).toBeGreaterThan(0);
});

test("replacing avatar removes the old stored file and changes the public URL", async () => {
  const upload = async () => {
    const form = new FormData();
    form.append("file", pngFile());
    return uploadAvatar(request("/api/v1/users/me/avatar", { method: "POST", form, cookie: alice.cookie }));
  };
  const first = await upload();
  const firstData = (await json(first)).data;
  const oldKey = avatarKeyFromImage(alice.id, firstData.image);
  const second = await upload();
  const secondData = (await json(second)).data;

  expect(first.status).toBe(200);
  expect(second.status).toBe(200);
  expect(secondData.image).not.toBe(firstData.image);
  expect(oldKey).not.toBeNull();
  await expect(openFile(oldKey!)).resolves.toBeNull();
});

// Lines 27–28: the file is saved before the profile update; if the update fails, the new file must be removed.
// A temporary trigger makes Postgres reject the update for this one user — a real DB error, no mock.
test("POST /users/me/avatar removes the newly saved file when the profile update fails", async () => {
  const carol = await signUpUser({ name: "FE2 Day 3 avatar rollback" });
  const avatarDir = path.join(path.resolve(process.env.UPLOAD_DIR!), "avatars", carol.id);
  const filesInDir = () => readdir(avatarDir).catch(() => [] as string[]);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});

  await testDb().execute(sql.raw(`
    create function reject_avatar_update() returns trigger language plpgsql as $$
    begin raise exception 'simulated avatar update failure'; end $$;
    create trigger reject_avatar_update before update of image on "user"
      for each row when (new.id = '${carol.id}') execute function reject_avatar_update();
  `));
  try {
    const form = new FormData();
    form.append("file", pngFile());
    const res = await uploadAvatar(request("/api/v1/users/me/avatar", { method: "POST", form, cookie: carol.cookie }));

    expect(res.status).toBe(500);
    expect((await json(res)).error.code).toBe("INTERNAL_ERROR");
    expect(log).toHaveBeenCalledOnce();
  } finally {
    await testDb().execute(sql.raw(`drop trigger reject_avatar_update on "user"; drop function reject_avatar_update();`));
    log.mockRestore();
  }

  const [row] = await testDb().select({ image: user.image }).from(user).where(eq(user.id, carol.id));
  expect(row.image).toBeNull();
  expect(await filesInDir()).toEqual([]);
});

test("public avatar route rejects malformed user IDs", async () => {
  const res = await getPublicAvatar(request("/api/v1/users/bad%2Fid/avatar"), params({ id: "bad/id" }));
  expect(res.status).toBe(404);
});

test("public avatar route returns 404 when user has no avatar or is deleted", async () => {
  const noAvatar = await getPublicAvatar(request(`/api/v1/users/${bob.id}/avatar`), params({ id: bob.id }));
  await testDb().update(user).set({ deletedAt: new Date() }).where(eq(user.id, bob.id));
  const deleted = await getPublicAvatar(request(`/api/v1/users/${bob.id}/avatar`), params({ id: bob.id }));
  expect(noAvatar.status).toBe(404);
  expect(deleted.status).toBe(404);
});
