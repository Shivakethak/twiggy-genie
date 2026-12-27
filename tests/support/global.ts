import type { TestProject } from "vitest/node";
import { startTestPostgres } from "./postgres.ts";
declare module "vitest" { interface ProvidedContext { pgBase: string } }
export default async function setup(project: TestProject) {
  const { base, stop } = await startTestPostgres(Number(process.env.TEST_PG_PORT ?? 5434));
  project.provide("pgBase", base);
  return stop;
}
