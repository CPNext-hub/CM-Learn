import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("[migrate] DATABASE_URL is required");
  process.exit(1);
}

const sql = postgres(url, { max: 1, onnotice: () => {} });

try {
  console.log("[migrate] applying database migrations...");
  await migrate(drizzle(sql), { migrationsFolder: "src/db/migrations" });
  console.log("[migrate] database migrations applied successfully.");
} finally {
  await sql.end();
}
