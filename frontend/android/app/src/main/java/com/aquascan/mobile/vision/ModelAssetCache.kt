package com.aquascan.mobile.vision

import android.content.Context
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest

/**
 * Extracts a bundled model asset once into app-private filesDir so ONNX Runtime loads it from disk
 * instead of holding it as a byte array in JVM heap. A `.sha256` sidecar invalidates the copy when the
 * asset changes after an app update. Same semantics as OnnxScreener's own extraction (left untouched).
 */
internal object ModelAssetCache {

    fun extract(context: Context, assetPath: String): File {
        val outFile = File(context.filesDir, assetPath)
        val parent = outFile.parentFile ?: throw IllegalStateException("Model path has no parent directory.")
        if (!parent.exists()) parent.mkdirs()
        val hashFile = File(parent, "${outFile.name}.sha256")

        val assetHash = sha256(context, assetPath)
        val expectedSize = try {
            context.assets.openFd(assetPath).use { it.length }
        } catch (_: Throwable) {
            -1L // compressed or otherwise not memory-mappable: skip the size check
        }
        val cachedHash = if (hashFile.isFile) hashFile.readText(Charsets.UTF_8).trim() else ""
        if (outFile.isFile && cachedHash == assetHash && (expectedSize <= 0L || outFile.length() == expectedSize)) {
            return outFile
        }

        val tmpFile = File(parent, "${outFile.name}.tmp")
        val tmpHashFile = File(parent, "${hashFile.name}.tmp")
        context.assets.open(assetPath).use { input ->
            FileOutputStream(tmpFile).use { output -> input.copyTo(output, bufferSize = 64 * 1024) }
        }
        if (outFile.exists()) outFile.delete()
        if (!tmpFile.renameTo(outFile)) {
            tmpFile.delete()
            throw IllegalStateException("Failed to finalize extracted model file.")
        }
        tmpHashFile.writeText(assetHash, Charsets.UTF_8)
        if (hashFile.exists()) hashFile.delete()
        if (!tmpHashFile.renameTo(hashFile)) {
            tmpHashFile.delete()
            hashFile.writeText(assetHash, Charsets.UTF_8)
        }
        return outFile
    }

    private fun sha256(context: Context, assetPath: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
        val buf = ByteArray(64 * 1024)
        context.assets.open(assetPath).use { input ->
            while (true) {
                val n = input.read(buf)
                if (n <= 0) break
                digest.update(buf, 0, n)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }
}
