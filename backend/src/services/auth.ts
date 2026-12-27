import bcrypt from "bcryptjs";
import { randomBytes, randomUUID } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { CommerceError, normalizeAllergens, type EvalTokenInput, type LoginInput, type Profile, type RegisterInput } from "@twiggy/shared";
import type { z } from "zod";
import type { Config } from "../config.ts";
import type { Db } from "../db.ts";
import { isUuid, profileView } from "./commerce.ts";

const DAY = 86_400_000;
const TTL = { WEB: 7 * DAY, MCP: 30 * DAY, EVAL: 7 * DAY } as const;
export interface Identity { userId: string; sessionId: string; kind: keyof typeof TTL }

export class Auth {
  private readonly key: Uint8Array;
  // Compared against when the email is unknown, so timing doesn't reveal accounts.
  private readonly dummyHash = bcrypt.hashSync(randomBytes(16).toString("hex"), 11);
  constructor(private readonly db: Db, private readonly cfg: Config) { this.key = new TextEncoder().encode(cfg.jwtSecret); }

  async register(input: z.output<typeof RegisterInput>): Promise<{ token: string; user: Profile }> {
    const passwordHash = await bcrypt.hash(input.password, 11);
    const user = await this.db.user.create({
      data: {
        name: input.name, email: input.email, passwordHash, address: input.address, city: input.city, diet: input.diet,
        allergens: normalizeAllergens(input.allergens), defaultBudget: input.default_budget,
      },
    }).catch((e: { code?: string }) => {
      if (e.code === "P2002") throw new CommerceError("EMAIL_TAKEN", "An account with this email already exists. Sign in instead.", 409);
      throw e;
    });
    return { token: (await this.issue(user.id, "WEB")).token, user: profileView(user) };
  }

  async login(input: z.output<typeof LoginInput>): Promise<{ token: string; user: Profile }> {
    const user = await this.db.user.findUnique({ where: { email: input.email } });
    const ok = await bcrypt.compare(input.password, user?.passwordHash ?? this.dummyHash);
    if (!user?.passwordHash || !ok) throw new CommerceError("INVALID_CREDENTIALS", "That email and password don't match.", 401);
    return { token: (await this.issue(user.id, "WEB")).token, user: profileView(user) };
  }

  /** Integration flow: always a brand-new, password-less user that cannot log in through the web app. */
  async createEvalUser(input: z.output<typeof EvalTokenInput>): Promise<{ token: string }> {
    const id = randomUUID();
    await this.db.user.create({
      data: {
        id, kind: "EVAL", name: "Integration user", email: `eval-${id}@integration.invalid`, passwordHash: null,
        address: `City centre, ${input.city}`, city: input.city, diet: input.diet, allergens: normalizeAllergens(input.allergens),
        defaultBudget: input.budget ? Math.round(input.budget) : null,
      },
    });
    return { token: (await this.issue(id, "EVAL")).token };
  }

  async issue(userId: string, kind: Identity["kind"]) {
    const expiresAt = new Date(Date.now() + TTL[kind]);
    const session = await this.db.authSession.create({ data: { userId, kind, expiresAt } });
    const token = await new SignJWT({ sid: session.id }).setProtectedHeader({ alg: "HS256" }).setSubject(userId)
      .setIssuer("twiggy-genie").setAudience("twiggy-api").setIssuedAt().setExpirationTime(expiresAt).sign(this.key);
    return { token, expires_at: expiresAt.toISOString() };
  }

  async verify(header: string | undefined): Promise<Identity> {
    const token = /^Bearer\s+(\S+)$/i.exec(header ?? "")?.[1];
    const deny = () => new CommerceError("UNAUTHENTICATED", "Please sign in.", 401);
    if (!token) throw deny();
    let sub: string | undefined, sid: unknown;
    try {
      const { payload } = await jwtVerify(token, this.key, { algorithms: ["HS256"], issuer: "twiggy-genie", audience: "twiggy-api" });
      sub = payload.sub; sid = payload.sid;
    } catch { throw deny(); }
    if (!sub || typeof sid !== "string" || !isUuid(sid)) throw deny();
    const session = await this.db.authSession.findFirst({ where: { id: sid, userId: sub, revokedAt: null, expiresAt: { gt: new Date() } } });
    if (!session) throw deny();
    return { userId: sub, sessionId: sid, kind: session.kind };
  }
  async revoke(sessionId: string) { await this.db.authSession.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: new Date() } }); }
}
