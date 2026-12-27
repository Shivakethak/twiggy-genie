/**
 * The full acceptance journey in a real browser, against a running app with its web build served.
 *   npm start   then   npm run e2e [-- --mobile]
 * Uses the installed Chrome. Screenshots go to docs/screenshots.
 */
import { mkdirSync } from "node:fs";
import { chromium, type Page } from "playwright-core";

const base = process.env.BASE_URL ?? "http://localhost:4000";
const mobile = process.argv.includes("--mobile");
const tag = mobile ? "mobile" : "desktop";
mkdirSync("docs/screenshots", { recursive: true });
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? "chrome", headless: true });
const ctx = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, isMobile: mobile, hasTouch: mobile, baseURL: base });
const page: Page = await ctx.newPage();
page.setDefaultTimeout(12_000);
const problems: string[] = [];
page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error" && !/401|409|422/.test(m.text())) problems.push(`console: ${m.text().slice(0, 200)}`); });
let n = 0;
const step = async (name: string, fn: () => Promise<unknown>) => { try { await fn(); console.log(`ok   ${++n}. ${name}`); } catch (e) { await page.screenshot({ path: `docs/screenshots/FAIL-${tag}.png` }); console.log(`FAIL ${++n}. ${name}\n     ${(e as Error).message.split("\n").slice(0, 6).join("\n     ")}`); await browser.close(); process.exit(1); } };
const shot = (name: string) => page.screenshot({ path: `docs/screenshots/${name}-${tag}.png` });
const must = (ok: unknown, m: string) => { if (!ok) throw new Error(m); };
const say = async (text: string) => { await page.locator("#ask").fill(text); await page.getByRole("button", { name: "Send" }).click(); await page.getByRole("button", { name: "Stop Genie" }).waitFor({ state: "hidden" }); };
const api = (path: string): Promise<any> => page.evaluate(async (p) => { const token = Object.values(localStorage as unknown as Record<string, string>).map((v) => /eyJ[\w-]+\.[\w-]+\.[\w-]+/.exec(v)?.[0]).find(Boolean); return (await (await fetch(`/api${p}`, { headers: { Authorization: `Bearer ${token}` } })).json() as any).data; }, path);
const email = `e2e-${Date.now()}-${tag}@example.com`;

await step("open the app and reach registration", async () => { await page.goto("/register"); await page.getByLabel("Name").waitFor(); await shot("register"); });
await step("register with diet, allergy, budget and address", async () => {
  await page.getByLabel("Name").fill("Asha Rao"); await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill("a-long-password");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByText("Vegetarian", { exact: true }).first().click();
  await page.getByText(/^peanuts?$/i).first().click();
  await page.getByLabel(/Usual budget/).fill("500"); await page.getByLabel("Delivery address").fill("12 MG Road, Bengaluru");
  await shot("taste-profile");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.locator("#ask").waitFor();
  const p = await api("/profile"); must(p.diet === "veg" && p.allergens.includes("peanut") && p.default_budget === 500, `profile was ${JSON.stringify(p)}`);
});
await step("log out and log back in", async () => {
  if (mobile) await page.getByRole("button", { name: "Open menu" }).click();
  await page.getByRole("button", { name: "Log out" }).filter({ visible: true }).first().click();
  await page.getByLabel("Email").fill(email); await page.getByLabel("Password").fill("a-long-password"); await page.getByRole("button", { name: "Log in" }).click();
  await page.locator("#ask").waitFor(); await page.getByText("What are you craving today?").waitFor(); await page.waitForTimeout(900); await shot("home");
});
await step("Genie finds dishes without touching the cart", async () => { await say("Find something spicy under ₹900"); await page.getByText(/My top pick is/).first().waitFor(); await page.waitForTimeout(400); await shot("chat"); must((await api("/cart")).item_count === 0, "cart changed"); });
await step("add and change quantity by chat", async () => { await say("Add the first one"); await say("Make it two"); must((await api("/cart")).item_count === 2, "quantity isn't 2"); await say("Make it one"); });
await step("Genie shows a confirmation and places nothing", async () => { await say("Order this"); await page.getByRole("region", { name: "Confirm your order" }).waitFor(); await page.waitForTimeout(400); await shot("confirm"); must((await api("/orders")).length === 0, "an order exists already"); });
await step("the confirmation survives a reload", async () => { await page.reload(); await page.getByRole("region", { name: "Confirm your order" }).waitFor(); });
await step("confirm, and the order is placed", async () => { await page.getByRole("region", { name: "Confirm your order" }).getByRole("button", { name: /confirm|place/i }).click(); await page.getByText(/is placed\./).first().waitFor(); must((await api("/orders")).length === 1, "no order"); await page.waitForTimeout(400); await shot("placed"); });
await step("tracking page updates live, without a reload", async () => {
  const [o] = await api("/orders"); await page.goto(`/orders/${o.id}`); await page.getByText(/simulated delivery/i).first().waitFor(); await shot("tracking");
  await page.getByText(/accepted/i).first().waitFor();
  const seen = await page.evaluate<string>("document.body.innerText");
  await page.waitForFunction((before) => (globalThis as any).document.body.innerText !== before, seen, { timeout: 40_000 });
});
await step("discover, preferences, profile and group pages", async () => {
  for (const [path, name] of [["/discover", "discover"], ["/restaurants/R001", "restaurant"], ["/orders", "orders"], ["/preferences", "preferences"], ["/profile", "profile"], ["/group", "group"]] as const) {
    await page.goto(path); await page.getByRole("heading", { level: 1 }).first().waitFor(); await page.waitForTimeout(900); await shot(name);
    const wide = Number(await page.evaluate("document.documentElement.scrollWidth - innerWidth")); must(wide <= 1, `${path} overflows by ${wide}px`);
  }
});
await step("no page errors", async () => must(!problems.length, problems.join("\n")));
await browser.close();
