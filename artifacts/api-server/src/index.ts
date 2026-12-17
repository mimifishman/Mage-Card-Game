import { createServer } from "http";
import app from "./app";
import { createWsServer } from "./ws/manager";
import { logger } from "./lib/logger";
// Side-effect imports: these register their hooks (turn clock timeouts,
// disconnect forfeits) with the timer and WebSocket modules.
import { resumeTurnClocks } from "./services/turnClock";
import "./services/disconnects";
import { startOpenTableSweeper } from "./services/openTables";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const httpServer = createServer(app);
createWsServer(httpServer);

httpServer.listen(port, () => {
  logger.info({ port }, "Server listening");
  resumeTurnClocks().catch((err) => {
    logger.error({ err }, "Failed to resume turn clocks");
  });
  startOpenTableSweeper();
});

httpServer.on("error", (err) => {
  logger.error({ err }, "HTTP server error");
  process.exit(1);
});
