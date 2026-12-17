import { randomUUID } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AppConfig } from "../config.js";
import type { Logger } from "../shared/logger.js";
import type { DeviceRegistry } from "../signaling/registry.js";
import { isBearerAuthorized, isLoopbackRequest } from "./auth.js";
import { UpdateStore } from "./update.js";

interface HttpDependencies {
  config: AppConfig;
  registry: DeviceRegistry;
  logger: Logger;
  /** 可选注入，便于测试；缺省按 config.updateDir 构造。 */
  updateStore?: UpdateStore;
}

function sendJson(
  response: ServerResponse,
  statusCode: number,
  body: unknown,
  requestId: string,
): void {
  const payload = JSON.stringify(body);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Request-Id": requestId,
  });
  response.end(payload);
}

function sendError(
  response: ServerResponse,
  statusCode: number,
  title: string,
  detail: string,
  requestId: string,
  extraHeaders: Record<string, string> = {},
): void {
  for (const [name, value] of Object.entries(extraHeaders)) {
    response.setHeader(name, value);
  }
  sendJson(response, statusCode, { title, status: statusCode, detail, request_id: requestId }, requestId);
}

export function createHttpServer(dependencies: HttpDependencies): Server {
  const { config, registry, logger } = dependencies;
  const updateStore = dependencies.updateStore ?? new UpdateStore(config.updateDir);

  return createServer((request: IncomingMessage, response: ServerResponse) => {
    const requestId = randomUUID();
    const method = request.method ?? "GET";
    const url = new URL(request.url ?? "/", "http://localhost");
    const startedAt = Date.now();

    response.on("finish", () => {
      logger.info("HTTP request completed", {
        requestId,
        method,
        // 管理接口路径也不记录：连“有人来取过令牌”这件事都不留痕。
        path: url.pathname === "/admin/token" ? "/admin/*" : url.pathname,
        statusCode: response.statusCode,
        durationMs: Date.now() - startedAt,
      });
    });

    /**
     * 运维专用：返回当前鉴权令牌。仅本机可访问，APK 无法通过公网取得。
     * 没有 Bearer 校验——否则会形成“要令牌才能取令牌”的循环；
     * 安全性由「环回地址 + 拒绝代理头 + nginx 不反代该路径」三层保证。
     */
    if (url.pathname === "/admin/token") {
      if (method !== "GET") {
        response.setHeader("Allow", "GET");
        sendError(response, 405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint", requestId);
        return;
      }
      if (!isLoopbackRequest(request)) {
        sendError(response, 403, "FORBIDDEN", "This endpoint is local-only", requestId);
        return;
      }
      sendJson(response, 200, { authToken: config.authToken }, requestId);
      return;
    }

    if (url.pathname === "/health" || url.pathname === "/ready") {
      if (method !== "GET") {
        response.setHeader("Allow", "GET");
        sendError(response, 405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint", requestId);
        return;
      }
      sendJson(
        response,
        200,
        {
          status: "ok",
          uptimeSeconds: Math.round(process.uptime()),
          onlineDevices: registry.size,
        },
        requestId,
      );
      return;
    }

    /**
     * App 更新：版本信息与 APK 都由本机托管，不再依赖 GitHub（国内下载慢/被墙）。
     * 与设备接口同样要求 Bearer——App 连接信令用的就是这把令牌，天然具备。
     */
    if (url.pathname === "/version") {
      if (method !== "GET") {
        response.setHeader("Allow", "GET");
        sendError(response, 405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint", requestId);
        return;
      }
      if (!isBearerAuthorized(request.headers.authorization, config.authToken)) {
        sendError(response, 401, "UNAUTHORIZED", "A valid bearer token is required", requestId, {
          "WWW-Authenticate": "Bearer",
        });
        return;
      }
      const info = updateStore.read();
      if (info === null) {
        sendError(response, 404, "NO_UPDATE_PACKAGE", "No update package is available", requestId);
        return;
      }
      sendJson(response, 200, info, requestId);
      return;
    }

    if (url.pathname.startsWith("/apk/")) {
      if (method !== "GET") {
        response.setHeader("Allow", "GET");
        sendError(response, 405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint", requestId);
        return;
      }
      if (!isBearerAuthorized(request.headers.authorization, config.authToken)) {
        sendError(response, 401, "UNAUTHORIZED", "A valid bearer token is required", requestId, {
          "WWW-Authenticate": "Bearer",
        });
        return;
      }
      const requestedName = url.pathname.slice("/apk/".length);
      const apkPath = updateStore.apkPath(requestedName);
      if (apkPath === null) {
        sendError(response, 404, "NOT_FOUND", "APK package does not exist", requestId);
        return;
      }
      const size = statSync(apkPath).size;
      response.writeHead(200, {
        "Content-Type": "application/vnd.android.package-archive",
        "Content-Length": size,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      // 流式返回，50MB 不进内存；客户端断开时及时销毁读流。
      const stream = createReadStream(apkPath);
      stream.on("error", () => response.destroy());
      response.on("close", () => stream.destroy());
      stream.pipe(response);
      return;
    }

    if (url.pathname === "/api/devices") {
      if (method !== "GET") {
        response.setHeader("Allow", "GET");
        sendError(response, 405, "METHOD_NOT_ALLOWED", "Use GET for this endpoint", requestId);
        return;
      }
      if (!isBearerAuthorized(request.headers.authorization, config.authToken)) {
        sendError(
          response,
          401,
          "UNAUTHORIZED",
          "A valid bearer token is required",
          requestId,
          { "WWW-Authenticate": "Bearer" },
        );
        return;
      }

      sendJson(response, 200, { devices: registry.listPublic() }, requestId);
      return;
    }

    sendError(response, 404, "NOT_FOUND", "Endpoint does not exist", requestId);
  });
}
