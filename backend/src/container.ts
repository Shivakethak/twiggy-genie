/** Composition root: builds every service once and wires the modules together. */
import { AnthropicProvider, Genie, LlmProvider, RulesProvider, type AgentProvider, type TurnReport, type Vocabulary } from "@twiggy/agent";
import { pino, type Logger } from "pino";
import type { Config } from "./config.ts";
import { createPrisma, type Db } from "./db.ts";
import { Auth } from "./services/auth.ts";
import { Catalog } from "./services/catalog.ts";
import { Commerce } from "./services/commerce.ts";
import { Conversations } from "./services/conversations.ts";
import { Groups } from "./services/groups.ts";
import { createSealer } from "./utils/crypto.ts";
import { UserEvents } from "./utils/events.ts";

export interface Overrides { now?: () => Date; provider?: AgentProvider; onTurn?: (r: TurnReport) => void; log?: Logger }
export interface Services {
  cfg: Config; db: Db; log: Logger; now: () => Date; events: UserEvents; auth: Auth; catalog: Catalog; commerce: Commerce;
  groups: Groups; conversations: Conversations; genie: Genie; provider: AgentProvider;
}
export function createServices(cfg: Config, o: Overrides = {}): Services {
  const now = o.now ?? (() => new Date());
  const log = o.log ?? pino({ level: cfg.logLevel, redact: ["req.headers.authorization", "*.confirmation_id", "*.token", "*.password"] });
  const db = createPrisma(cfg.databaseUrl);
  const events = new UserEvents();
  const catalog = new Catalog(db, cfg, now);
  const commerce = new Commerce(db, cfg, catalog, events, now);
  const sealer = createSealer(cfg.stateKey);
  const conversations = new Conversations(db, commerce, sealer);
  let vocabulary: Promise<Vocabulary> | undefined;
  const loadVocabulary = () => (vocabulary ??= Promise.all([
    db.dish.findMany({ distinct: ["name"], select: { name: true, restaurant: { select: { cuisine: true } } } }), db.restaurant.findMany({ select: { id: true, name: true } }),
  ]).then(([d, restaurants]) => ({ dishes: d.map((x) => x.name), cuisines: Object.fromEntries(d.map((x) => [x.name, x.restaurant.cuisine])), restaurants })).catch((e: unknown) => { vocabulary = undefined; throw e; }));
  const useClaude = cfg.provider === "anthropic" || (cfg.provider === "auto" && cfg.anthropicKey);
  if (useClaude && !cfg.anthropicKey) throw new Error("GENIE_PROVIDER=anthropic needs ANTHROPIC_API_KEY.");
  const useLlm = !useClaude && (cfg.provider === "llm" || (cfg.provider === "auto" && cfg.llm.apiKey));
  if (useLlm && !cfg.llm.apiKey) throw new Error("GENIE_PROVIDER=llm needs LLM_API_KEY.");
  const provider = o.provider ?? (useClaude ? new AnthropicProvider({ apiKey: cfg.anthropicKey!, model: cfg.model, effort: cfg.effort })
    : useLlm ? new LlmProvider({ ...cfg.llm, apiKey: cfg.llm.apiKey! }) : new RulesProvider());
  const genie = new Genie({
    commerce, store: conversations, provider, sealer, vocabulary: loadVocabulary,
    onTurn: (r) => { log.info({ intent: r.intent.intent, state: r.state, tools: r.tools.map((t) => t.name), ms: r.latency_ms, usage: r.usage }, "genie turn"); o.onTurn?.(r); },
  });
  return { cfg, db, log, now, events, auth: new Auth(db, cfg), catalog, commerce, groups: new Groups(db, commerce), conversations, genie, provider };
}
