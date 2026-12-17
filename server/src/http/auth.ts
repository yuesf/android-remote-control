import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";

/** IPv4 / IPv6 的环回地址。管理接口只对这些来源开放。 */
const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * 判断管理接口请求是否真的来自本机。
 *
 * 除了校验 socket 的远端地址，还必须拒绝带代理头的请求：nginx 反代时
 * remoteAddress 也是 127.0.0.1，单看地址会把公网请求误当成机内调用。
 * 只要出现任一 X-Forwarded-* / X-Real-IP，就一律视作非本机。
 */
export function isLoopbackRequest(request: IncomingMessage): boolean {
  const remote = request.socket.remoteAddress ?? "";
  if (!LOOPBACK_ADDRESSES.has(remote)) {
    return false;
  }
  const headers = request.headers;
  return !(
    headers["x-forwarded-for"] !== undefined ||
    headers["x-real-ip"] !== undefined ||
    headers["x-forwarded-proto"] !== undefined ||
    headers["forwarded"] !== undefined
  );
}

export function isBearerAuthorized(header: string | undefined, expectedToken: string): boolean {
  if (!header?.startsWith("Bearer ")) {
    return false;
  }

  const provided = Buffer.from(header.slice("Bearer ".length), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (provided.length !== expected.length) {
    return false;
  }

  return timingSafeEqual(provided, expected);
}
