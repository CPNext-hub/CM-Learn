import { eq } from "drizzle-orm";
import { beforeAll, expect, test } from "vitest";
import { GET as downloadSheet } from "@/app/api/v1/sheets/[id]/download/route";
import { sheetFiles, sheets } from "@/db/schema";
import { saveFile, validateUpload } from "@/lib/storage";
import { signUpUser, type TestUser } from "../helpers/auth";
import { cleanDbBeforeAll, testDb } from "../helpers/db";
import { pdfFile } from "../helpers/files";
import { json, params, request } from "../helpers/request";

cleanDbBeforeAll();

let alice: TestUser;
let bob: TestUser;
beforeAll(async () => {
  alice = await signUpUser({ name: "FE2 Day 3 download owner" });
  bob = await signUpUser({ name: "FE2 Day 3 download viewer" });
});

async function addSheet(ownerId: string, title: string, status: "draft" | "published" = "published", withFile = true) {
  const [sheet] = await testDb().insert(sheets).values({ ownerId, title, status }).returning({ id: sheets.id });
  if (withFile) {
    const validated = await validateUpload(pdfFile(`${title}.pdf`));
    const storageKey = await saveFile(`sheets/${sheet.id}`, validated);
    await testDb().insert(sheetFiles).values({
      sheetId: sheet.id,
      versionNo: 1,
      assetType: "original",
      storageKey,
      mimeType: validated.kind.mime,
      sizeBytes: validated.bytes.byteLength,
    });
  }
  return sheet.id;
}

test("published sheet downloads as attachment without exposing storage key", async () => {
  const id = await addSheet(alice.id, "Published study sheet");
  const res = await downloadSheet(request(`/api/v1/sheets/${id}/download`), params({ id }));
  const [file] = await testDb().select().from(sheetFiles).where(eq(sheetFiles.sheetId, id));

  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/pdf");
  expect(res.headers.get("content-disposition")).toContain("attachment");
  expect(res.headers.get("content-disposition")).toContain("filename*=UTF-8''Published%20study%20sheet.pdf");
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect((await res.arrayBuffer()).byteLength).toBe(file.sizeBytes);
  expect((await res.headers.get("content-disposition")) ?? "").not.toContain(file.storageKey);
});

test("inline=1 previews a PDF in browser", async () => {
  const id = await addSheet(alice.id, "Inline preview");
  const res = await downloadSheet(request(`/api/v1/sheets/${id}/download?inline=1`), params({ id }));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-disposition")).toContain("inline");
});

test("guest may download a published sheet", async () => {
  const id = await addSheet(alice.id, "Guest access");
  const res = await downloadSheet(request(`/api/v1/sheets/${id}/download`), params({ id }));
  expect(res.status).toBe(200);
});

test("owner may download draft while another user cannot see it", async () => {
  const id = await addSheet(alice.id, "Private draft", "draft");
  const ownerRes = await downloadSheet(request(`/api/v1/sheets/${id}/download`, { cookie: alice.cookie }), params({ id }));
  const otherRes = await downloadSheet(request(`/api/v1/sheets/${id}/download`, { cookie: bob.cookie }), params({ id }));
  expect(ownerRes.status).toBe(200);
  expect(otherRes.status).toBe(404);
  expect((await json(otherRes)).error.code).toBe("NOT_FOUND");
});

test("missing sheet or a deleted sheet returns 404", async () => {
  const id = await addSheet(alice.id, "Deleted download");
  await testDb().update(sheets).set({ deletedAt: new Date() }).where(eq(sheets.id, id));
  const missing = await downloadSheet(request("/api/v1/sheets/11111111-1111-4111-8111-111111111111/download"), params({ id: "11111111-1111-4111-8111-111111111111" }));
  const deleted = await downloadSheet(request(`/api/v1/sheets/${id}/download`), params({ id }));
  expect(missing.status).toBe(404);
  expect(deleted.status).toBe(404);
});

test("missing file row or missing file on disk returns 404", async () => {
  const noRowId = await addSheet(alice.id, "No file row", "published", false);
  const missingDiskId = await addSheet(alice.id, "Missing on disk", "published", false);
  await testDb().insert(sheetFiles).values({
    sheetId: missingDiskId,
    versionNo: 1,
    assetType: "original",
    storageKey: `sheets/${missingDiskId}/missing.pdf`,
    mimeType: "application/pdf",
    sizeBytes: 10,
  });
  expect((await downloadSheet(request(`/api/v1/sheets/${noRowId}/download`), params({ id: noRowId }))).status).toBe(404);
  expect((await downloadSheet(request(`/api/v1/sheets/${missingDiskId}/download`), params({ id: missingDiskId }))).status).toBe(404);
});
