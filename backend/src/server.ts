import "dotenv/config";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createServices } from "./container.ts";
import { startSimulator } from "./simulator/simulator.ts";

const cfg = loadConfig();
const services = createServices(cfg);
const stopSimulator = startSimulator(() => services.commerce.advanceDueOrders(), (err) => services.log.error({ err }, "simulator tick failed"));
const server = createApp(services).listen(cfg.port, () => services.log.info({ port: cfg.port, genie: services.provider.name, mcp: `${cfg.publicUrl}/mcp` }, "Twiggy Genie is running"));

let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  services.log.info({ signal }, "shutting down");
  stopSimulator();
  server.close();
  setTimeout(() => server.closeAllConnections(), 5000).unref();
  await services.db.$disconnect();
  setTimeout(() => process.exit(0), 200).unref();
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("unhandledRejection", (err) => services.log.error({ err }, "unhandled rejection"));
