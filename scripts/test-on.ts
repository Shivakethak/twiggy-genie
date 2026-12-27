/** Runs part of the database suite against its own PostgreSQL port, so parts can run side by side. */
import { spawn } from "node:child_process";
const [port, ...paths] = process.argv.slice(2);
spawn(process.execPath, ["node_modules/vitest/vitest.mjs", "run", "--project", "db", ...paths], { stdio: "inherit", env: { ...process.env, TEST_PG_PORT: port } })
  .on("exit", (code) => process.exit(code ?? 1));
