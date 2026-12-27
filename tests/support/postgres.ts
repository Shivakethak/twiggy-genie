/** Starts a disposable PostgreSQL (or uses TEST_DATABASE_URL) and prepares a migrated, seeded template database. */
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { importDataset } from "../../prisma/seed.ts";
import { startLocalPostgres } from "../../scripts/local-db.ts";

export const TEMPLATE = "twiggy_template";
const at = (base: string, database: string) => { const u = new URL(base); u.pathname = `/${database}`; return u.toString(); };

export async function startTestPostgres(port: number) {
  let base = process.env.TEST_DATABASE_URL;
  let stop = async () => {};
  if (!base) {
    const dir = join(tmpdir(), `twiggy-pg-${process.pid}-${port}`);
    const local = await startLocalPostgres(dir, port, "postgres_admin", false);
    base = local.url;
    // Windows can hold files for a moment after the server exits. A leftover temp folder must not fail the run.
    stop = async () => {
      const tolerate = (e: unknown) => { if (!["EBUSY", "EPERM", "ENOTEMPTY"].includes((e as NodeJS.ErrnoException).code ?? "")) throw e; };
      await local.pg.stop().catch(tolerate);
      try { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); }
      catch (e) { tolerate(e); console.warn(`Could not remove ${dir}; it is safe to delete.`); }
    };
  }
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query(`DROP DATABASE IF EXISTS ${TEMPLATE}`);
  await admin.query(`CREATE DATABASE ${TEMPLATE}`);
  await admin.end();
  const url = at(base, TEMPLATE);
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  for (const d of readdirSync("prisma/migrations").sort()) if (!d.endsWith(".toml")) await c.query(readFileSync(`prisma/migrations/${d}/migration.sql`, "utf8"));
  await c.end();
  await importDataset(url, () => {});
  return { base, stop };
}
export async function cloneDatabase(base: string, name: string) {
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  await admin.query("SELECT pg_advisory_lock(42)"); // A template can only be copied by one session at a time.
  await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  await admin.query(`CREATE DATABASE ${name} TEMPLATE ${TEMPLATE}`);
  await admin.end();
  return at(base, name);
}
