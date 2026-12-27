/** Starts a real PostgreSQL for development, no Docker or install needed. */
import EmbeddedPostgres from "embedded-postgres";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

export async function startLocalPostgres(dir: string, port: number, database: string, persistent = true) {
  const databaseDir = resolve(dir);
  const pg = new EmbeddedPostgres({
    databaseDir, port, user: "twiggy", password: "twiggy", persistent,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    // A disposable database doesn't need to survive a power cut; a persistent one does.
    postgresFlags: persistent ? [] : ["-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"],
    onLog: () => {}, onError: (e) => { if (process.env.PG_DEBUG) console.error(e); },
  });
  if (!existsSync(resolve(databaseDir, "PG_VERSION"))) await pg.initialise();
  await pg.start();
  try { await pg.createDatabase(database); } catch { /* already exists */ }
  return { pg, url: `postgresql://twiggy:twiggy@localhost:${port}/${database}` };
}

if (process.argv[1]?.replaceAll("\\", "/").endsWith("scripts/local-db.ts")) {
  const { pg, url } = await startLocalPostgres(".pgdata", 5433, "twiggy");
  console.log(`PostgreSQL ready at ${url} (Ctrl+C to stop)`);
  const stop = async () => { await pg.stop(); process.exit(0); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  setInterval(() => {}, 1 << 30);
}
