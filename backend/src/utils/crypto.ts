import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const newConfirmationId = () => `conf_${randomBytes(32).toString("base64url")}`;

/** AES-256-GCM, used so conversation state never stores a usable confirmation id in the clear. */
export function createSealer(secret: string) {
  const key = createHash("sha256").update(secret).digest();
  return {
    seal(plain: string): string {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
    },
    open(sealed: string): string | null {
      try {
        const b = Buffer.from(sealed, "base64url");
        const d = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
        d.setAuthTag(b.subarray(12, 28));
        return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
      } catch { return null; }
    },
  };
}
