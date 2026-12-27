import { z } from "zod";

const bool = (d: boolean) => z.string().optional().transform((v) => (v === undefined || v === "" ? d : v.toLowerCase() === "true"));
const optional = z.string().optional().transform((v) => v?.trim() || undefined);
const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().default(4000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters (openssl rand -hex 32)"),
  STATE_ENCRYPTION_KEY: z.string().min(32, "STATE_ENCRYPTION_KEY must be at least 32 characters (openssl rand -hex 32)"),
  CORS_ORIGINS: z.string().default("http://localhost:5173"),
  PUBLIC_URL: optional,
  RENDER_EXTERNAL_URL: optional,
  ANTHROPIC_API_KEY: optional,
  ANTHROPIC_MODEL: z.string().default("claude-opus-5-6"),
  ANTHROPIC_EFFORT: z.enum(["low", "medium", "high"]).default("low"),
  LLM_API_KEY: optional,
  LLM_BASE_URL: z.url().default("https://generativelanguage.googleapis.com/v1beta/openai"),
  LLM_MODEL: z.string().default("gemini-3.5-flash-lite"),
  LLM_BACKUP_MODEL: z.string().default("gemini-3.1-flash-lite"),
  LLM_RULES_FALLBACK: bool(true),
  LLM_MIN_GAP_MS: z.coerce.number().int().min(0).default(0),
  LLM_RETRY_WAITS_MS: z.string().default("700"),
  GENIE_PROVIDER: z.enum(["auto", "anthropic", "llm", "rules"]).default("auto"),
  HIGH_VALUE_LIMIT: z.coerce.number().int().positive().default(2000),
  CONFIRMATION_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  DELIVERY_FEE: z.coerce.number().int().min(0).default(0),
  TAX_PERCENT: z.coerce.number().min(0).max(50).default(0),
  OPENING_HOURS: z.enum(["enforce", "ignore"]).default("enforce"),
  SIM_STAGE_SECONDS: z.string().default("25,25,40,45"),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
  EVAL_TOKEN_ENABLED: bool(true),
  LOG_LEVEL: z.string().default("info"),
});

export type Config = ReturnType<typeof loadConfig>;
export function loadConfig(env: Record<string, string | undefined> = process.env) {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid configuration:\n${parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  }
  const e = parsed.data;
  const stages = e.SIM_STAGE_SECONDS.split(",").map(Number);
  if (stages.length !== 4 || stages.some((n) => !Number.isFinite(n) || n < 0)) {
    throw new Error("SIM_STAGE_SECONDS must be four non-negative numbers, e.g. 25,25,40,45");
  }
  return {
    env: e.NODE_ENV, port: e.PORT, databaseUrl: e.DATABASE_URL, jwtSecret: e.JWT_SECRET, stateKey: e.STATE_ENCRYPTION_KEY,
    corsOrigins: e.CORS_ORIGINS.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean),
    publicUrl: (e.PUBLIC_URL ?? e.RENDER_EXTERNAL_URL ?? `http://localhost:${e.PORT}`).replace(/\/$/, ""),
    anthropicKey: e.ANTHROPIC_API_KEY, model: e.ANTHROPIC_MODEL, effort: e.ANTHROPIC_EFFORT, provider: e.GENIE_PROVIDER,
    llm: { apiKey: e.LLM_API_KEY, baseURL: e.LLM_BASE_URL, model: e.LLM_MODEL, backupModel: e.LLM_BACKUP_MODEL || undefined, rulesFallback: e.LLM_RULES_FALLBACK, retryWaitMs: e.LLM_RETRY_WAITS_MS.split(",").map(Number), minGapMs: e.LLM_MIN_GAP_MS },
    highValueLimit: e.HIGH_VALUE_LIMIT, confirmationTtlMs: e.CONFIRMATION_TTL_SECONDS * 1000,
    deliveryFee: e.DELIVERY_FEE, taxPercent: e.TAX_PERCENT, enforceHours: e.OPENING_HOURS === "enforce",
    simStageMs: stages.map((n) => n * 1000), rateLimit: e.RATE_LIMIT_PER_MINUTE, evalEnabled: e.EVAL_TOKEN_ENABLED, logLevel: e.LOG_LEVEL,
  };
}
