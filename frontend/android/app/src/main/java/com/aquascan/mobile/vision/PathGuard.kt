package com.aquascan.mobile.vision

import android.content.Context
import java.io.File
import java.io.IOException

/**
 * Restricts plugin file I/O strictly to app-private directories (`filesDir` and `cacheDir`)
 * so untrusted WebView inputs cannot read or overwrite arbitrary files on the device.
 */
internal object PathGuard {

    fun resolveReadablePhoto(context: Context, rawPath: String?): File {
        val file = resolvePrivateFile(context, rawPath, label = "photoPath")
        if (!file.exists() || !file.isFile || !file.canRead()) {
            throw IllegalArgumentException("photoPath does not point to a readable file inside app storage.")
        }
        return file
    }

    fun resolveWritableOutput(context: Context, rawPath: String?, inputPhoto: File? = null): File {
        val file = resolvePrivateFile(context, rawPath, label = "annotatedPath")
        if (file.exists() && file.isDirectory) {
            throw IllegalArgumentException("annotatedPath cannot point to a directory.")
        }
        val lower = file.name.lowercase()
        if (!lower.endsWith(".jpg") && !lower.endsWith(".jpeg")) {
            throw IllegalArgumentException("annotatedPath must end with .jpg or .jpeg.")
        }
        if (inputPhoto != null && file.canonicalPath == inputPhoto.canonicalPath) {
            throw IllegalArgumentException("annotatedPath must be different from photoPath.")
        }
        val parent = file.parentFile
            ?: throw IllegalArgumentException("annotatedPath must have a parent directory inside app storage.")
        val roots = allowedRoots(context)
        if (!isInsideAnyRoot(parent.canonicalFile, roots)) {
            throw SecurityException("annotatedPath parent escapes app-private storage.")
        }
        if (!parent.exists() && !parent.mkdirs()) {
            throw IOException("Could not create parent directory for annotatedPath.")
        }
        // Re-check canonical path after mkdirs to guard against symlink swaps.
        val canonical = file.canonicalFile
        if (!isInsideAnyRoot(canonical, roots)) {
            throw SecurityException("annotatedPath escapes app-private storage.")
        }
        return canonical
    }

    private fun resolvePrivateFile(context: Context, rawPath: String?, label: String): File {
        if (rawPath.isNullOrBlank()) {
            throw IllegalArgumentException("$label is required.")
        }
        val trimmed = rawPath.trim()
        if (trimmed.indexOf('\u0000') >= 0) {
            throw SecurityException("$label contains an illegal NUL byte.")
        }

        val roots = allowedRoots(context)
        val rawFile = File(trimmed)
        val candidate = if (rawFile.isAbsolute) {
            rawFile
        } else {
            File(context.filesDir, trimmed)
        }

        val canonical = try {
            candidate.canonicalFile
        } catch (exc: IOException) {
            throw SecurityException("$label could not be canonicalized.", exc)
        }

        if (!isInsideAnyRoot(canonical, roots)) {
            throw SecurityException("$label must stay within app-private filesDir or cacheDir.")
        }
        return canonical
    }

    private fun allowedRoots(context: Context): List<File> =
        listOf(context.filesDir.canonicalFile, context.cacheDir.canonicalFile)

    private fun isInsideAnyRoot(candidate: File, roots: List<File>): Boolean {
        val candidatePath = candidate.path
        return roots.any { root ->
            val rootPath = root.path
            candidatePath == rootPath || candidatePath.startsWith(rootPath + File.separator)
        }
    }
}
