import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { z } from "zod";

/** version.json 的字段：由发版流程写入 update/ 目录，与 APK 同放。 */
export const versionFileSchema = z.object({
  versionCode: z.number().int().positive(),
  versionName: z.string().trim().min(1),
  /** APK 文件名，只允许简单文件名，杜绝路径穿越。 */
  apkFile: z.string().regex(/^[A-Za-z0-9._-]+\.apk$/, "APK 文件名非法"),
  apkSize: z.number().int().nonnegative(),
  releaseNotes: z.string().optional().default(""),
});

export type VersionFile = z.infer<typeof versionFileSchema>;

/** App 检查更新时看到的形状：下载走本机 /apk/，不暴露任何外部域名。 */
export interface PublicUpdateInfo {
  versionCode: number;
  versionName: string;
  downloadPath: string;
  apkSize: number;
  releaseNotes: string;
}

export class UpdateStore {
  constructor(private readonly updateDir: string) {}

  /** 读取并校验 version.json；缺失或损坏返回 null（视为暂无更新）。 */
  read(): PublicUpdateInfo | null {
    const versionFile = join(this.updateDir, "version.json");
    if (!existsSync(versionFile)) {
      return null;
    }
    try {
      const parsed = versionFileSchema.parse(JSON.parse(readFileSync(versionFile, "utf8")));
      const apkPath = this.apkPath(parsed.apkFile);
      if (apkPath === null || !existsSync(apkPath)) {
        return null;
      }
      return {
        versionCode: parsed.versionCode,
        versionName: parsed.versionName,
        downloadPath: `/apk/${parsed.apkFile}`,
        apkSize: parsed.apkSize > 0 ? parsed.apkSize : statSync(apkPath).size,
        releaseNotes: parsed.releaseNotes,
      };
    } catch {
      // 版本文件损坏不能让 App 检查更新崩溃，按“暂无更新”处理。
      return null;
    }
  }

  /**
   * 把 URL 里的 APK 文件名解析成绝对路径。
   * 只允许 version.json 里登记的那一个文件名，且不含任何路径分隔符。
   */
  apkPath(requestedName: string): string | null {
    if (!/^[A-Za-z0-9._-]+\.apk$/.test(requestedName)) {
      return null;
    }
    const versionFile = join(this.updateDir, "version.json");
    if (!existsSync(versionFile)) {
      return null;
    }
    // 只服务 version.json 当前登记的文件，换版本时旧包自动失效。
    let allowed: string;
    try {
      allowed = versionFileSchema.parse(JSON.parse(readFileSync(versionFile, "utf8"))).apkFile;
    } catch {
      return null;
    }
    if (requestedName !== allowed || requestedName !== basename(requestedName)) {
      return null;
    }
    return join(this.updateDir, requestedName);
  }
}
