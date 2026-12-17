import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { after, before, test } from "node:test";
import type { AddressInfo } from "node:net";
import { createHttpServer } from "./app.js";
import { isLoopbackRequest } from "./auth.js";
import type { AppConfig } from "../config.js";
import { createLogger } from "../shared/logger.js";
import { DeviceRegistry } from "../signaling/registry.js";

function fakeRequest(remoteAddress: string | undefined, headers: Record<string, string>): IncomingMessage {
  return {
    socket: { remoteAddress },
    headers,
  } as unknown as IncomingMessage;
}

test("环回判定：接受本机地址", () => {
  for (const address of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
    assert.equal(isLoopbackRequest(fakeRequest(address, {})), true, address);
  }
});

test("环回判定：拒绝公网地址", () => {
  for (const address of ["8.152.3.131", "192.168.1.10", undefined, ""]) {
    assert.equal(isLoopbackRequest(fakeRequest(address, {})), false, String(address));
  }
});

test("环回判定：即便是环回地址，带代理头也拒绝（防 nginx 转发绕过）", () => {
  for (const header of ["x-forwarded-for", "x-real-ip", "x-forwarded-proto", "forwarded"]) {
    assert.equal(
      isLoopbackRequest(fakeRequest("127.0.0.1", { [header]: "1.2.3.4" })),
      false,
      header,
    );
  }
});

// ---- 真实 HTTP 端到端 ----
const TEST_TOKEN = "c".repeat(48);
let server: ReturnType<typeof createHttpServer>;
let baseUrl: string;

before(async () => {
  const config: AppConfig = {
    port: 0,
    bindHost: "127.0.0.1",
    authToken: TEST_TOKEN,
    authTokenFile: "data/auth-token",
    maxWebSocketPayloadBytes: 262_144,
    logLevel: "error",
    iceServers: [],
    pairingCodeFile: "data/pairing-codes.json",
    updateDir: "data/update",
  };
  server = createHttpServer({ config, registry: new DeviceRegistry(), logger: createLogger("error") });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
});

test("本机 GET /admin/token 返回当前令牌", async () => {
  const response = await fetch(`${baseUrl}/admin/token`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { authToken: string };
  assert.equal(body.authToken, TEST_TOKEN);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("带代理头访问 /admin/token 被拒 403", async () => {
  const response = await fetch(`${baseUrl}/admin/token`, {
    headers: { "X-Forwarded-For": "8.152.3.131" },
  });
  assert.equal(response.status, 403);
});

test("/admin/token 拒绝非 GET", async () => {
  const response = await fetch(`${baseUrl}/admin/token`, { method: "POST" });
  assert.equal(response.status, 405);
});
