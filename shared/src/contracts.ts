/** Interfaces that keep modules decoupled: MCP and the agent depend on these, not on the backend. */
import type {
  AddToCartInput, AddToCartOutput, CancelOutput, Cart, Dish, MenuInput, MenuOutput, Order, OrderPreview, PlaceOrderOutput,
  PreviewInput, Profile, ProfilePatch, SearchInput, SearchOutput,
} from "./schemas.ts";
import type { AgentState } from "./constants.ts";

export interface TasteProfile {
  order_count: number;
  frequent_dishes: { dish_id: string; name: string; restaurant_id: string; restaurant_name: string; times: number; price: number }[];
  frequent_restaurants: { id: string; name: string; orders: number }[];
  cuisines: { cuisine: string; orders: number }[];
  typical_spend: { min: number; median: number; max: number } | null;
  confirmed: { id: string; kind: string; value: string }[];
}

/** Every operation takes the authenticated user id from the verified token, never from tool arguments. */
export interface CommerceOperations {
  searchRestaurants(userId: string, input: SearchInput): Promise<SearchOutput>;
  getMenu(userId: string, input: MenuInput): Promise<MenuOutput>;
  addToCart(userId: string, input: AddToCartInput): Promise<AddToCartOutput>;
  viewCart(userId: string): Promise<Cart>;
  previewOrder(userId: string, input: PreviewInput): Promise<OrderPreview>;
  placeOrder(userId: string, confirmationId: string): Promise<PlaceOrderOutput>;
  trackOrder(userId: string, orderId: string): Promise<Order>;
  cancelOrder(userId: string, orderId: string, reason?: string): Promise<CancelOutput>;
  // Used by the web app and Genie only; deliberately not exposed over MCP.
  updateCartItem(userId: string, itemId: string, quantity: number): Promise<Cart>;
  removeCartItem(userId: string, itemId: string): Promise<Cart>;
  clearCart(userId: string): Promise<Cart>;
  listOrders(userId: string, limit?: number): Promise<Order[]>;
  getProfile(userId: string): Promise<Profile>;
  updateProfile(userId: string, patch: ProfilePatch): Promise<Profile>;
  getTaste(userId: string): Promise<TasteProfile>;
  /** Rebuilds a live preview. Null when the confirmation is no longer usable. */
  getPreview(userId: string, confirmationId: string): Promise<OrderPreview | null>;
}

export class CommerceError extends Error {
  constructor(public readonly code: string, message: string, public readonly status = 400, public readonly details?: unknown) {
    super(message);
    this.name = "CommerceError";
  }
}

export interface ToolTrace { id: string; tool: string; label: string; ok: boolean | null; summary?: string }
export interface Recommendation { dish: Dish; restaurant: { id: string; name: string; cuisine: string; rating: number | null; distance_km: number | null } }
export interface MessageCards {
  recommendations?: Recommendation[];
  cart?: Cart;
  preview?: OrderPreview;
  order?: Order;
  orders?: Order[];
  suggestions?: string[];
  traces?: ToolTrace[];
  provider?: string;
}
export interface ChatMessage { id: string; role: "user" | "assistant"; content: string; cards: MessageCards; created_at: string }
export interface ConversationSummary { id: string; title: string; updated_at: string }
export interface ConversationDetail extends ConversationSummary {
  state: AgentState;
  messages: ChatMessage[];
  /** The live preview awaiting approval, if it is still valid. */
  pending_preview: OrderPreview | null;
}

/** Server-sent events from POST /api/conversations/:id/messages. */
export type AgentEvent =
  | { type: "message_start"; conversation_id: string; message_id: string }
  | { type: "message_delta"; text: string }
  | { type: "activity"; label: string }
  | { type: "tool_start"; id: string; tool: string; label: string }
  | { type: "tool_result"; id: string; tool: string; label: string; ok: boolean; summary: string; cards?: MessageCards }
  | { type: "cart_update"; cart: Cart }
  | { type: "order_update"; order: Order }
  | { type: "message_complete"; message: ChatMessage; state: AgentState; pending_preview: OrderPreview | null; title: string }
  | { type: "error"; code: string; message: string };

export interface GroupView {
  id: string; code: string; name: string; status: "OPEN" | "ORDERED" | "CLOSED";
  is_organizer: boolean; organizer: { id: string; name: string };
  participants: { id: string; name: string; diet: string; item_count: number; subtotal: number; is_you: boolean }[];
  cart: Cart; order_id: string | null; expires_at: string;
}
