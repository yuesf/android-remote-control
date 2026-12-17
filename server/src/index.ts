import { resolveAuthToken } from "./auth-token.js";
import { loadConfig } from "./config.js";
import { createHttpServer } from "./http/app.js";
import { createLogger } from "./shared/logger.js";
import { DeviceRegistry } from "./signaling/registry.js";
import { attachSignalingServer } from "./signaling/server.js";

let config;
try {
  config = loadConfig();
} catch (error) {
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: "error",
      message: "Configuration is invalid",
      error: error instanceof Error ? error.message : "unknown error",
    }),
  );
  process.exit(1);
}

const logger = createLogger(config.logLevel);

// 令牌从本地文件解析或自动生成；绝不写进日志（只记录来源和文件位置）。
const tokenResult = resolveAuthToken(config.authTokenFile, process.env.AUTH_TOKEN);
config.authToken = tokenResult.token;
logger.info("Auth token resolved", { source: tokenResult.source, file: tokenResult.file });

const registry = new DeviceRegistry();
const server = createHttpServer({ config, registry, logger });
const signaling = attachSignalingServer(server, config, registry, logger);

server.listen(config.port, config.bindHost, () => {
  logger.info("Remote control signaling server started", {
    host: config.bindHost,
    port: config.port,
    webSocketPath: "/ws",
  });
});

server.on("error", (error) => {
  logger.error("HTTP server failed", { error: error.message });
});

let shuttingDown = false;

async function shutdown(signalName: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  logger.info("Shutting down", { signal: signalName });

  const forceExitTimer = setTimeout(() => {
    logger.error("Graceful shutdown timed out");
    process.exit(1);
  }, 10_000);
  forceExitTimer.unref();

  await signaling.close();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    // 残留的 HTTP keep-alive 空闲连接同样会挡住 close 回调。
    server.closeIdleConnections?.();
  });
  clearTimeout(forceExitTimer);
  logger.info("Shutdown complete");
}

for (const signalName of ["SIGINT", "SIGTERM"] as const) {
  process.on(signalName, () => {
    void shutdown(signalName)
      .then(() => process.exit(0))
      .catch((error: unknown) => {
        logger.error("Graceful shutdown failed", {
          error: error instanceof Error ? error.message : "unknown error",
        });
        process.exit(1);
      });
  });
}
