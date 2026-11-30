import { getCloudflareContext } from "@opennextjs/cloudflare";
import postgres, { type Sql } from "postgres";

// Raw-SQL client for app/api/v1/[[...path]]. It deliberately does NOT reuse db/client.ts's
// Drizzle client: Drizzle reconfigures postgres-js to return timestamps as plain strings,
// while these routes rely on the default parsing (Date → ISO string in JSON).
// Connection rules match db/client.ts:
//   - Cloudflare (Hyperdrive): a new client on every call — Workers cannot reuse I/O objects across requests.
//   - Node: one cached client per URL on globalThis, so `next dev` hot reloads reuse it instead of leaking pools.
const globalForSql = globalThis as typeof globalThis & { __cmLearnInteractionSql?: Map<string, Sql> };
const clients = (globalForSql.__cmLearnInteractionSql ??= new Map<string, Sql>());

function getHyperdriveUrl() {
  try {
    const { env } = getCloudflareContext();
    return (env as CloudflareEnv & { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE?.connectionString || undefined;
  } catch {
    // Local Next.js and Node runtimes use DATABASE_URL.
    return undefined;
  }
}

export async function getInteractionSql() {
  const hyperdriveUrl = getHyperdriveUrl();
  if (hyperdriveUrl) return postgres(hyperdriveUrl, { max: 1 });

  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("Set DATABASE_URL or configure the HYPERDRIVE binding.");
  let client = clients.get(url);
  if (!client) {
    client = postgres(url, { max: 1 });
    clients.set(url, client);
  }
  return client;
}
