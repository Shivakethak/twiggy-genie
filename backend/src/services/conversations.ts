import type { ConversationStore, StoredConversation } from "@twiggy/agent";
import { loadMemory } from "@twiggy/agent";
import { CommerceError, type ChatMessage, type ConversationDetail, type ConversationSummary, type MessageCards } from "@twiggy/shared";
import type { Db } from "../db.ts";
import type { Prisma } from "../generated/prisma/client.ts";
import type { createSealer } from "../utils/crypto.ts";
import { isUuid, type Commerce } from "./commerce.ts";

type Row = Prisma.MessageGetPayload<object>;
const view = (m: Row): ChatMessage => ({ id: m.id, role: m.role as ChatMessage["role"], content: m.content, cards: m.metadata as MessageCards, created_at: m.createdAt.toISOString() });

export class Conversations implements ConversationStore {
  constructor(private readonly db: Db, private readonly commerce: Commerce, private readonly sealer: ReturnType<typeof createSealer>) {}

  private async owned(userId: string, id: string) {
    const c = isUuid(id) ? await this.db.conversation.findFirst({ where: { id, userId } }) : null;
    if (!c) throw new CommerceError("CONVERSATION_NOT_FOUND", "That conversation doesn't exist.", 404);
    return c;
  }
  async load(userId: string, id: string): Promise<StoredConversation> {
    const c = await this.owned(userId, id);
    const recent = await this.db.message.findMany({ where: { conversationId: id }, orderBy: { createdAt: "desc" }, take: 60 });
    return { id: c.id, title: c.title, memory: c.state, messages: recent.reverse().map((m) => ({ role: m.role as "user" | "assistant", content: m.content })) };
  }
  async addMessage(conversationId: string, role: "user" | "assistant", content: string, cards: MessageCards): Promise<ChatMessage> {
    const { preview: _never, ...safe } = cards; // A preview carries a raw confirmation id.
    return view(await this.db.message.create({ data: { conversationId, role, content, metadata: JSON.parse(JSON.stringify(safe)) as Prisma.InputJsonObject } }));
  }
  async save(id: string, memory: unknown, title?: string) {
    await this.db.conversation.update({ where: { id }, data: { state: memory as Prisma.InputJsonObject, title } });
  }

  async list(userId: string): Promise<ConversationSummary[]> {
    const rows = await this.db.conversation.findMany({ where: { userId, messages: { some: {} } }, orderBy: { updatedAt: "desc" }, take: 50 });
    return rows.map((c) => ({ id: c.id, title: c.title, updated_at: c.updatedAt.toISOString() }));
  }
  async create(userId: string) { return this.detail(userId, (await this.db.conversation.create({ data: { userId } })).id); }
  async remove(userId: string, id: string) { await this.owned(userId, id); await this.db.conversation.delete({ where: { id } }); }
  async detail(userId: string, id: string): Promise<ConversationDetail> {
    const c = await this.owned(userId, id);
    const messages = await this.db.message.findMany({ where: { conversationId: id }, orderBy: { createdAt: "asc" }, take: 500 });
    const memory = loadMemory(c.state);
    const held = memory.pending && this.sealer.open(memory.pending.sealed);
    return {
      id: c.id, title: c.title, updated_at: c.updatedAt.toISOString(), state: memory.state, messages: messages.map(view),
      pending_preview: held ? await this.commerce.getPreview(userId, held) : null,
    };
  }
}
