import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** 48 位十六进制串 = 24 字节随机数的 hex 形式，与旧部署的令牌长度一致。 */
export const AUTH_TOKEN_HEX_LENGTH = 48;

export type AuthTokenSource = "file" | "environment" | "generated";

export interface AuthTokenResult {
  token: string;
  source: AuthTokenSource;
  file: string;
}

function normalizeToken(raw: string | undefined, label: string): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length < 16) {
    throw new Error(`${label} must contain at least 16 characters`);
  }
  return trimmed;
}

/**
 * 令牌的权威来源是服务端本地文件（gitignore，只有服务器进程能读）。
 *
 * 优先级：
 *   1. 本地文件存在 —— 直接用（重启后手机端配置不变）
 *   2. AUTH_TOKEN 环境变量存在 —— 旧部署兼容，首次运行时迁移落盘，
 *      之后一律以文件为准（避免环境变量被移除后令牌悄悄变化）
 *   3. 都没有 —— 自动生成 48 位随机串并落盘
 *
 * 文件权限固定 0600；目录 0700。项目根目录 .gitignore 已忽略 server/data/。
 */
export function resolveAuthToken(tokenFile: string, environmentToken: string | undefined): AuthTokenResult {
  if (existsSync(tokenFile)) {
    const token = normalizeToken(readFileSync(tokenFile, "utf8"), "auth token file");
    if (!token) {
      throw new Error(`Auth token file ${tokenFile} is empty`);
    }
    return { token, source: "file", file: tokenFile };
  }

  const inherited = normalizeToken(environmentToken, "AUTH_TOKEN");
  const token = inherited ?? randomBytes(AUTH_TOKEN_HEX_LENGTH / 2).toString("hex");
  const source: AuthTokenSource = inherited ? "environment" : "generated";

  mkdirSync(dirname(tokenFile), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(tokenFile, `${token}\n`, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }
    // 两个进程同时首启：输的一方读赢的一方写好的令牌，保证进程间一致。
    const winner = normalizeToken(readFileSync(tokenFile, "utf8"), "auth token file");
    if (!winner) {
      throw new Error(`Auth token file ${tokenFile} is empty`);
    }
    return { token: winner, source: "file", file: tokenFile };
  }
  chmodSync(tokenFile, 0o600);
  return { token, source, file: tokenFile };
}
