import axios, { AxiosError } from "axios";
import type {
  AddToCartOutput, CancelOutput, Cart, ChatMessage, AgentState, ConversationDetail, ConversationSummary, GroupView,
  MenuOutput, Order, OrderPreview, PlaceOrderOutput, Profile, ProfilePatch, Recommendation, Restaurant, RestaurantWithDishes, TasteProfile,
} from "@twiggy/shared";

export const API_URL: string = import.meta.env.VITE_API_URL ?? "";
const TOKEN_KEY = "twiggy.token";
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class ApiError extends Error {
  constructor(public code: string, message: string, public status = 0, public details?: unknown) { super(message); }
}
let onUnauthorized = () => {};
export const setUnauthorizedHandler = (fn: () => void) => { onUnauthorized = fn; };
export const notifyUnauthorized = () => onUnauthorized();

const http = axios.create({ baseURL: API_URL, timeout: 30_000 });
http.interceptors.request.use((c) => {
  const token = getToken();
  if (token) c.headers.Authorization = `Bearer ${token}`;
  return c;
});
http.interceptors.response.use(undefined, (e: AxiosError<{ error?: { code: string; message: string; details?: unknown } }>) => {
  const status = e.response?.status ?? 0;
  const body = e.response?.data?.error;
  if (status === 401 && getToken()) onUnauthorized();
  throw new ApiError(body?.code ?? (status ? "REQUEST_FAILED" : "OFFLINE"),
    body?.message ?? (status ? "Something went wrong on our side. Try again." : "Can't reach Twiggy right now. Check your connection and try again."), status, body?.details);
});

const unwrap = async <T>(p: Promise<{ data: { data: T } }>) => (await p).data.data;
const get = <T>(url: string, params?: object) => unwrap<T>(http.get(url, { params }));
const post = <T>(url: string, body: object = {}) => unwrap<T>(http.post(url, body));
const patch = <T>(url: string, body: object) => unwrap<T>(http.patch(url, body));
const del = <T>(url: string) => unwrap<T>(http.delete(url));

export interface RegisterBody { name: string; email: string; password: string; address: string; city: string; diet: string; allergens: string[]; default_budget: number | null }
export interface Session { token: string; user: Profile }
export interface RestaurantFilters {
  city?: string; cuisine?: string; diet?: string; min_rating?: number; max_price?: number; max_eta_minutes?: number;
  spice_level?: number; query?: string; open_only?: boolean; page?: number; page_size?: number;
}
export interface RestaurantPage { results: RestaurantWithDishes[]; pagination: { page: number; page_size: number; total: number; total_pages: number }; notes: string[] }
export interface Meta { provider: "anthropic" | "llm" | "rules"; model: string | null; opening_hours_enforced: boolean; simulated_delivery: boolean }
const enc = encodeURIComponent;

export const api = {
  register: (b: RegisterBody) => post<Session>("/api/auth/register", b),
  login: (b: { email: string; password: string }) => post<Session>("/api/auth/login", b),
  logout: () => post<unknown>("/api/auth/logout"),
  mcpToken: () => post<{ token: string; expires_at: string; mcp_url: string }>("/api/auth/mcp-token"),
  meta: () => get<Meta>("/api/meta"),
  profile: () => get<Profile>("/api/profile"),
  updateProfile: (b: ProfilePatch) => patch<Profile>("/api/profile", b),
  restaurants: (f: RestaurantFilters) => get<RestaurantPage>("/api/restaurants", f),
  restaurant: (id: string) => get<Restaurant>(`/api/restaurants/${enc(id)}`),
  menu: (id: string, f: { diet?: string; max_price?: number; spice_level?: number } = {}) => get<MenuOutput>(`/api/restaurants/${enc(id)}/menu`, f),
  cart: () => get<Cart>("/api/cart"),
  addToCart: (b: { dish_id: string; quantity: number; replace_cart?: boolean }) => post<AddToCartOutput>("/api/cart/items", b),
  setQuantity: (id: string, quantity: number) => patch<Cart>(`/api/cart/items/${enc(id)}`, { quantity }),
  removeItem: (id: string) => del<Cart>(`/api/cart/items/${enc(id)}`),
  clearCart: () => del<Cart>("/api/cart"),
  preview: (b: { delivery_address?: string; special_instructions?: string } = {}) => post<OrderPreview>("/api/cart/preview", b),
  placeOrder: (confirmation_id: string) => post<PlaceOrderOutput>("/api/orders", { confirmation_id }),
  orders: () => get<Order[]>("/api/orders"),
  order: (id: string) => get<Order>(`/api/orders/${enc(id)}`),
  cancelOrder: (id: string, reason?: string) => post<CancelOutput>(`/api/orders/${enc(id)}/cancel`, reason ? { reason } : {}),
  conversations: () => get<ConversationSummary[]>("/api/conversations"),
  newConversation: () => post<ConversationDetail>("/api/conversations"),
  conversation: (id: string) => get<ConversationDetail>(`/api/conversations/${enc(id)}`),
  deleteConversation: (id: string) => del<unknown>(`/api/conversations/${enc(id)}`),
  confirmInChat: (id: string, confirmation_id: string) =>
    post<{ result: PlaceOrderOutput; message: ChatMessage; state: AgentState; pending_preview: OrderPreview | null }>(`/api/conversations/${enc(id)}/confirm`, { confirmation_id }),
  declineInChat: (id: string) => post<{ message: ChatMessage; state: AgentState }>(`/api/conversations/${enc(id)}/decline`),
  taste: () => get<TasteProfile>("/api/preferences"),
  addPreference: (kind: "cuisine" | "dish" | "note", value: string) => post<TasteProfile>("/api/preferences", { kind, value }),
  removePreference: (id: string) => del<TasteProfile>(`/api/preferences/${enc(id)}`),
  recommendations: () => get<{ heading: string; reason: string; items: Recommendation[] }>("/api/recommendations"),
  groups: () => get<GroupView[]>("/api/groups"),
  createGroup: (name: string) => post<GroupView>("/api/groups", { name }),
  group: (code: string) => get<GroupView>(`/api/groups/${enc(code)}`),
  joinGroup: (code: string) => post<GroupView>(`/api/groups/${enc(code)}/join`),
  addGroupItem: (code: string, dish_id: string, quantity: number) => post<GroupView>(`/api/groups/${enc(code)}/items`, { dish_id, quantity }),
  setGroupItem: (code: string, itemId: string, quantity: number) => patch<GroupView>(`/api/groups/${enc(code)}/items/${enc(itemId)}`, { quantity }),
  removeGroupItem: (code: string, itemId: string) => del<GroupView>(`/api/groups/${enc(code)}/items/${enc(itemId)}`),
  previewGroup: (code: string) => post<OrderPreview>(`/api/groups/${enc(code)}/preview`),
};
export const errorText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again.");
