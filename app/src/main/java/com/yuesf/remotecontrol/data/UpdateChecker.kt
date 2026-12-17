package com.yuesf.remotecontrol.data

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.util.Log
import com.yuesf.remotecontrol.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * App 更新检查与 APK 下载：全部走用户已配置的自有信令服务器，不依赖 GitHub。
 *
 * 背景：检查更新走 api.github.com 通常能通，但下载走 github.com/releases/download
 * 在国内无代理时极慢（实测 50MB 用了 175 秒）且常被中断；而 App 的 callTimeout 只有
 * 30 秒，必然超时。改为服务端托管 version.json + APK，取包走服务器 IP，稳定可控。
 *
 * - baseUrl 复用用户在设置页填的 serverUrl（连信令同一个地址），无需额外配置。
 * - /version 与 /apk 都用连信令的 Bearer 令牌鉴权，App 天然具备。
 * - versionCode 是唯一版本序号；服务端 version.json 里的 versionCode 与本机比较。
 * - 任何网络/解析异常都转成可读错误，界面层只负责展示，不崩溃。
 */
object UpdateChecker {
    private const val TAG = "UpdateChecker"
    private const val APK_CACHE_NAME = "update.apk"

    // 下载 50MB 级别的安装包：连接 15s、单次读 30s、整体放宽到 5 分钟。
    // 走自有服务器通常几秒到几十秒完成，5 分钟只是给弱网留足余量。
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .callTimeout(5, TimeUnit.MINUTES)
        .build()

    data class UpdateInfo(
        val versionName: String,
        val versionCode: Int,
        val downloadUrl: String,
        val releaseNotes: String,
        val apkSizeBytes: Long,
    )

    sealed interface CheckResult {
        data class Available(val info: UpdateInfo) : CheckResult
        data object UpToDate : CheckResult
        data class Failed(val message: String) : CheckResult
    }

    /**
     * 检查是否有新版本。必须在协程里调用（内部切 IO）。
     *
     * @param serverUrl 用户在设置页填的信令服务器地址（如 http://1.2.3.4:8787 或 http://IP/rc）
     * @param authToken 连信令用的访问令牌
     */
    suspend fun check(serverUrl: String, authToken: String): CheckResult = withContext(Dispatchers.IO) {
        val base = serverUrl.toHttpUrlOrNull()
            ?: return@withContext CheckResult.Failed("服务器地址无效，无法检查更新")
        val url = base.newBuilder()
            .addPathSegment("version")
            .build()
        val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $authToken")
            .get()
            .build()
        try {
            client.newCall(request).execute().use { response ->
                when (response.code) {
                    404 -> {
                        // 服务端还没有托管更新包：视为暂无更新，不打扰用户。
                        Log.i(TAG, "no update package on server")
                        CheckResult.UpToDate
                    }
                    200 -> parseVersion(base, response.body?.string().orEmpty())
                    else -> CheckResult.Failed("检查更新失败（HTTP ${response.code}）")
                }
            }
        } catch (e: IOException) {
            Log.w(TAG, "check failed", e)
            CheckResult.Failed("检查更新失败：${e.message ?: "网络不可用"}")
        } catch (e: Exception) {
            Log.w(TAG, "parse failed", e)
            CheckResult.Failed("更新信息解析失败：${e.message ?: "格式异常"}")
        }
    }

    /** 解析服务端 /version 的 JSON；downloadPath 拼成绝对 URL。 */
    private fun parseVersion(base: okhttp3.HttpUrl, json: String): CheckResult {
        val obj = JSONObject(json)
        val remoteCode = obj.optInt("versionCode", 0)
        if (remoteCode <= 0) {
            return CheckResult.Failed("更新信息缺少版本号")
        }
        if (remoteCode <= BuildConfig.VERSION_CODE) {
            return CheckResult.UpToDate
        }
        val versionName = obj.optString("versionName", "").ifBlank { "unknown" }
        val downloadPath = obj.optString("downloadPath", "")
        if (downloadPath.isBlank()) {
            return CheckResult.Failed("更新信息缺少下载地址")
        }
        val downloadUrl = base.newBuilder()
            .addPathSegments(downloadPath.trimStart('/'))
            .build()
            .toString()

        return CheckResult.Available(
            UpdateInfo(
                versionName = versionName,
                versionCode = remoteCode,
                downloadUrl = downloadUrl,
                releaseNotes = obj.optString("releaseNotes", "").trim(),
                apkSizeBytes = obj.optLong("apkSize", 0L),
            ),
        )
    }

    /**
     * 下载 APK 到应用缓存目录，返回本地文件。调用方用 FileProvider 拉起安装。
     * onProgress 回调 0..100，在 IO 协程里调用。
     */
    suspend fun downloadApk(
        context: Context,
        info: UpdateInfo,
        authToken: String,
        onProgress: (Int) -> Unit,
    ): File = withContext(Dispatchers.IO) {
        val request = Request.Builder()
            .url(info.downloadUrl)
            .header("Authorization", "Bearer $authToken")
            .get()
            .build()
        // 每次下载覆盖同名文件，避免旧版本残留占空间。
        val outFile = File(context.cacheDir, APK_CACHE_NAME)
        if (outFile.exists()) outFile.delete()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw IOException("下载失败（HTTP ${response.code}）")
            }
            val body = response.body ?: throw IOException("下载响应为空")
            val total = body.contentLength()
            body.byteStream().use { input ->
                outFile.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var read: Int
                    var downloaded = 0L
                    var lastProgress = -1
                    while (input.read(buffer).also { read = it } != -1) {
                        output.write(buffer, 0, read)
                        downloaded += read
                        if (total > 0) {
                            val progress = (downloaded * 100 / total).toInt().coerceIn(0, 100)
                            if (progress != lastProgress) {
                                lastProgress = progress
                                onProgress(progress)
                            }
                        }
                    }
                }
            }
        }
        if (outFile.length() < 1024) {
            throw IOException("下载文件异常（${outFile.length()} 字节）")
        }
        outFile
    }

    /** 读取本机版本展示串，供设置页显示。 */
    fun currentVersionLabel(context: Context): String {
        val pInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            context.packageManager.getPackageInfo(
                context.packageName,
                PackageManager.PackageInfoFlags.of(0),
            )
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getPackageInfo(context.packageName, 0)
        }
        val code = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pInfo.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            pInfo.versionCode.toLong()
        }
        return "${pInfo.versionName} ($code)"
    }
}
