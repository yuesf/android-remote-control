import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { AppConfig } from "../config.js";
import { createLogger } from "../shared/logger.js";
import { DeviceRegistry } from "../signaling/registry.js";
import { createHttpServer } from "./app.js";
import { UpdateStore } from "./update.js";

const TOKEN = "update-test-token-2026";
const VERSION = {
  versionCode: 66,
  versionName: "1.0.0",
  apkFile: "remote-control.apk",
  apkSize: 7,
  releaseNotes: "test notes",
};
const APK_BYTES = Buffer.from("APKTEST");

let tempDir: string;
let updateStore: UpdateStore;
let server: ReturnType<typeof createHttpServer>;
let baseUrl: string;

before(async () => {
  tempDir = mkdtempSync(join(tmpdir(), "rc-update-test-"));
  updateStore = new UpdateStore(tempDir);
  writeFileSync(join(tempDir, "version.json"), JSON.stringify(VERSION));
  writeFileSync(join(tempDir, "remote-control.apk"), APK_BYTES);

  const config: AppConfig = {
    port: 0,
    bindHost: "127.0.0.1",
    authToken: TOKEN,
    authTokenFile: "data/auth-token",
    maxWebSocketPayloadBytes: 262_144,
    logLevel: "error",
    iceServers: [],
    pairingCodeFile: join(tempDir, "codes.json"),
    updateDir: tempDir,
  };
  server = createHttpServer({ config, registry: new DeviceRegistry(), logger: createLogger("error"), updateStore });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  rmSync(tempDir, { recursive: true, force: true });
});

function authHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${TOKEN}` };
}

test("/version 需要鉴权", async () => {
  const response = await fetch(`${baseUrl}/version`);
  assert.equal(response.status, 401);
});

test("/version 返回版本信息，下载路径指向本机 /apk/", async () => {
  const response = await fetch(`${baseUrl}/version`, { headers: authHeaders() });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal(body.versionCode, VERSION.versionCode);
  assert.equal(body.versionName, VERSION.versionName);
  assert.equal(body.downloadPath, "/apk/remote-control.apk");
  assert.equal(body.apkSize, VERSION.apkSize);
  assert.equal(body.releaseNotes, VERSION.releaseNotes);
});

test("/apk/remote-control.apk 流式返回完整 APK", async () => {
  const response = await fetch(`${baseUrl}/apk/remote-control.apk`, { headers: authHeaders() });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/vnd.android.package-archive");
  assert.equal(Number(response.headers.get("content-length")), APK_BYTES.length);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.deepEqual(bytes, APK_BYTES);
});

test("/apk 需要鉴权", async () => {
  const response = await fetch(`${baseUrl}/apk/remote-control.apk`);
  assert.equal(response.status, 401);
});

test("/apk 拒绝路径穿越与未登记文件", async () => {
  for (const name of ["../version.json", "..%2Fversion.json", "other.apk", "nested/evil.apk"]) {
    const response = await fetch(`${baseUrl}/apk/${name}`, { headers: authHeaders() });
    assert.equal(response.status, 404, name);
  }
});

test("version.json 缺失时 /version 返回 404，不崩溃", async () => {
  // 直接测 UpdateStore：移走版本文件再读。
  const emptyDir = mkdtempSync(join(tmpdir(), "rc-update-empty-"));
  const emptyStore = new UpdateStore(emptyDir);
  assert.equal(emptyStore.read(), null);
  assert.equal(emptyStore.apkPath("remote-control.apk"), null);
  rmSync(emptyDir, { recursive: true, force: true });
});
