import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { AUTH_TOKEN_HEX_LENGTH, resolveAuthToken } from "./auth-token.js";

function withTempDir(run: (dir: string, tokenFile: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "rc-token-test-"));
  try {
    run(dir, join(dir, "data", "auth-token"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("首次启动自动生成 48 位令牌并落盘", () => {
  withTempDir((_dir, tokenFile) => {
    const result = resolveAuthToken(tokenFile, undefined);
    assert.equal(result.source, "generated");
    assert.match(result.token, /^[0-9a-f]{48}$/);
    assert.equal(result.token.length, AUTH_TOKEN_HEX_LENGTH);
    assert.equal(readFileSync(tokenFile, "utf8").trim(), result.token);
  });
});

test("重启后复用同一令牌，手机端配置不失效", () => {
  withTempDir((_dir, tokenFile) => {
    const first = resolveAuthToken(tokenFile, undefined);
    const second = resolveAuthToken(tokenFile, undefined);
    assert.equal(second.token, first.token);
    assert.equal(second.source, "file");
  });
});

test("旧部署的 AUTH_TOKEN 环境变量会迁移落盘，之后以文件为准", () => {
  withTempDir((_dir, tokenFile) => {
    const legacy = "a".repeat(48);
    const first = resolveAuthToken(tokenFile, legacy);
    assert.equal(first.source, "environment");
    assert.equal(first.token, legacy);
    assert.equal(readFileSync(tokenFile, "utf8").trim(), legacy);

    // 环境变量消失或改变都不影响：文件是唯一权威来源。
    const second = resolveAuthToken(tokenFile, "b".repeat(48));
    assert.equal(second.token, legacy);
    assert.equal(second.source, "file");
  });
});

test("令牌文件权限为 0600（POSIX）", () => {
  withTempDir((_dir, tokenFile) => {
    resolveAuthToken(tokenFile, undefined);
    if (process.platform === "win32") return;
    assert.equal(statSync(tokenFile).mode & 0o777, 0o600);
  });
});
