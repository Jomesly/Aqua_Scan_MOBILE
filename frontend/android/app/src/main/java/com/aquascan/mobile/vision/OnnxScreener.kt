package com.aquascan.mobile.vision

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import ai.onnxruntime.TensorInfo
import android.content.Context
import org.opencv.core.Mat
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.nio.FloatBuffer
import java.security.MessageDigest
import kotlin.math.max
import kotlin.math.min

/**
 * Thread-safe ONNX Runtime YOLOv8s detector mirroring backend/tilapiers/vision/screening.py.
 *
 * Extracts the bundled ONNX asset once into app-private filesDir so ORT loads it directly from
 * disk instead of holding a 44 MB byte array in JVM heap.
 */
internal class OnnxScreener(private val context: Context) : Closeable {

    private val lock = Any()
    private var env: OrtEnvironment? = null
    private var session: OrtSession? = null
    private var inputName: String = "images"
    private var initialized = false
    private var available = false
    private var closed = false
    private var loadError: String? = null

    fun info(): ModelInfo {
        ensureLoaded()
        return ModelInfo(
            name = VisionConstants.MODEL_NAME,
            available = available,
            error = loadError,
            classes = VisionConstants.CLASS_LABELS.toList(),
        )
    }

    fun isAvailable(): Boolean {
        ensureLoaded()
        return available
    }

    private fun ensureLoaded() {
        synchronized(lock) {
            if (closed || initialized) return
            initialized = true
            try {
                val modelFile = extractModelAsset(context)
                val ortEnv = OrtEnvironment.getEnvironment()
                val options = OrtSession.SessionOptions().apply {
                    setIntraOpNumThreads(2)
                    setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
                }
                val ortSession = options.use { opt ->
                    ortEnv.createSession(modelFile.absolutePath, opt)
                }
                val firstInput = ortSession.inputInfo.entries.firstOrNull()
                    ?: throw IllegalStateException("ONNX model has no inputs.")
                val tensorInfo = firstInput.value.info as? TensorInfo
                    ?: throw IllegalStateException("ONNX input is not a tensor.")
                val shape = tensorInfo.shape
                if (shape.size != 4 || shape[1] != 3L || shape[2] != VisionConstants.IMGSZ.toLong() ||
                    shape[3] != VisionConstants.IMGSZ.toLong()
                ) {
                    ortSession.close()
                    throw IllegalStateException("Unexpected ONNX input shape: ${shape.contentToString()}")
                }
                env = ortEnv
                session = ortSession
                inputName = firstInput.key
                available = true
                loadError = null
            } catch (exc: Throwable) {
                available = false
                loadError = "Could not load ONNX model: ${exc.message ?: exc.javaClass.simpleName}"
            }
        }
    }

    /**
     * Run YOLOv8s inference on a BGR crop stretched to 640x640 (no letterbox), matching
     * `Screener.predict()` in `backend/tilapiers/vision/screening.py`.
     */
    fun predict(cropBgr: Mat, confThreshold: Double): List<Detection> {
        ensureLoaded()
        if (!available || cropBgr.empty()) return emptyList()

        val imgW = cropBgr.cols().toDouble()
        val imgH = cropBgr.rows().toDouble()
        val imgSz = VisionConstants.IMGSZ
        val planeSize = imgSz * imgSz

        val square = Mat()
        val rgb = Mat()
        val floatData = FloatArray(3 * planeSize)
        try {
            Imgproc.resize(cropBgr, square, Size(imgSz.toDouble(), imgSz.toDouble()))
            Imgproc.cvtColor(square, rgb, Imgproc.COLOR_BGR2RGB)

            val pixels = ByteArray(planeSize * 3)
            rgb.get(0, 0, pixels)
            var p = 0
            for (i in 0 until planeSize) {
                floatData[i] = (pixels[p].toInt() and 0xFF) / 255.0f
                floatData[planeSize + i] = (pixels[p + 1].toInt() and 0xFF) / 255.0f
                floatData[2 * planeSize + i] = (pixels[p + 2].toInt() and 0xFF) / 255.0f
                p += 3
            }
        } finally {
            rgb.release()
            square.release()
        }

        synchronized(lock) {
            val ortEnv = env ?: return emptyList()
            val ortSession = session ?: return emptyList()

            val inputShape = longArrayOf(1L, 3L, imgSz.toLong(), imgSz.toLong())
            val inputBuffer = FloatBuffer.wrap(floatData)
            OnnxTensor.createTensor(ortEnv, inputBuffer, inputShape).use { inputTensor ->
                ortSession.run(mapOf(inputName to inputTensor)).use { result ->
                    val outputTensor = result[0] as? OnnxTensor ?: return emptyList()
                    val shape = outputTensor.info.shape
                    val outBuf = outputTensor.floatBuffer
                    return decodeYoloOutput(outBuf, shape, imgW, imgH, confThreshold)
                }
            }
        }
    }

    private fun decodeYoloOutput(
        buffer: FloatBuffer,
        shape: LongArray,
        imgW: Double,
        imgH: Double,
        confThreshold: Double,
    ): List<Detection> {
        if (shape.size != 3 || shape[0] != 1L) return emptyList()
        val d1 = shape[1].toInt()
        val d2 = shape[2].toInt()
        val numClasses = VisionConstants.CLASS_LABELS.size
        val channelsFirst = d1 == 4 + numClasses
        val channelsLast = d2 == 4 + numClasses
        if (!channelsFirst && !channelsLast) return emptyList()

        val numAnchors = if (channelsFirst) d2 else d1
        val stride = if (channelsFirst) numAnchors else (4 + numClasses)
        val imgSzD = VisionConstants.IMGSZ.toDouble()
        val sx = imgW / imgSzD
        val sy = imgH / imgSzD

        val candidates = ArrayList<Detection>()
        for (a in 0 until numAnchors) {
            var bestCls = -1
            var bestScore = Float.NEGATIVE_INFINITY
            for (c in 0 until numClasses) {
                val score = if (channelsFirst) {
                    buffer.get((4 + c) * stride + a)
                } else {
                    buffer.get(a * stride + 4 + c)
                }
                if (score > bestScore) {
                    bestScore = score
                    bestCls = c
                }
            }
            if (bestCls < 0 || bestScore < confThreshold) continue

            val cx: Double
            val cy: Double
            val bw: Double
            val bh: Double
            if (channelsFirst) {
                cx = buffer.get(0 * stride + a).toDouble()
                cy = buffer.get(1 * stride + a).toDouble()
                bw = buffer.get(2 * stride + a).toDouble()
                bh = buffer.get(3 * stride + a).toDouble()
            } else {
                val base = a * stride
                cx = buffer.get(base).toDouble()
                cy = buffer.get(base + 1).toDouble()
                bw = buffer.get(base + 2).toDouble()
                bh = buffer.get(base + 3).toDouble()
            }

            val x1 = max(0.0, min(imgSzD, cx - bw / 2.0)) * sx
            val y1 = max(0.0, min(imgSzD, cy - bh / 2.0)) * sy
            val x2 = max(0.0, min(imgSzD, cx + bw / 2.0)) * sx
            val y2 = max(0.0, min(imgSzD, cy + bh / 2.0)) * sy

            candidates.add(
                Detection(
                    cls = VisionConstants.CLASS_LABELS[bestCls],
                    conf = VisionConstants.roundTo(bestScore.toDouble(), 4),
                    box = doubleArrayOf(
                        VisionConstants.roundTo(x1, 1),
                        VisionConstants.roundTo(y1, 1),
                        VisionConstants.roundTo(x2, 1),
                        VisionConstants.roundTo(y2, 1),
                    ),
                ),
            )
        }
        return nmsClassAware(candidates, VisionConstants.NMS_IOU.toDouble())
    }

    private fun nmsClassAware(candidates: List<Detection>, iouThreshold: Double): List<Detection> {
        if (candidates.isEmpty()) return emptyList()
        val kept = ArrayList<Detection>()
        val grouped = candidates.groupBy { it.cls }
        for ((_, group) in grouped) {
            val remaining = group.sortedByDescending { it.conf }.toMutableList()
            while (remaining.isNotEmpty()) {
                val best = remaining.removeAt(0)
                kept.add(best)
                remaining.removeAll { other -> iou(best.box, other.box) >= iouThreshold }
            }
        }
        return kept.sortedByDescending { it.conf }
    }

    private fun iou(a: DoubleArray, b: DoubleArray): Double {
        val ix1 = max(a[0], b[0])
        val iy1 = max(a[1], b[1])
        val ix2 = min(a[2], b[2])
        val iy2 = min(a[3], b[3])
        val inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
        val areaA = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1])
        val areaB = max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1])
        val union = areaA + areaB - inter
        return if (union > 0.0) inter / union else 0.0
    }

    private fun extractModelAsset(context: Context): File {
        val outFile = File(context.filesDir, VisionConstants.MODEL_ASSET_PATH)
        val hashFile = File(outFile.parentFile, "${outFile.name}.sha256")
        val parent = outFile.parentFile
        if (parent != null && !parent.exists()) parent.mkdirs()

        val assetHash = computeAssetSha256(context, VisionConstants.MODEL_ASSET_PATH)
        val expectedSize = try {
            context.assets.openFd(VisionConstants.MODEL_ASSET_PATH).use { it.length }
        } catch (_: Throwable) {
            -1L
        }
        val cachedHash = if (hashFile.isFile) hashFile.readText(Charsets.UTF_8).trim() else ""
        if (outFile.isFile && cachedHash == assetHash && (expectedSize <= 0L || outFile.length() == expectedSize)) {
            return outFile
        }

        val tmpFile = File(outFile.parentFile, "${outFile.name}.tmp")
        val tmpHashFile = File(outFile.parentFile, "${hashFile.name}.tmp")
        context.assets.open(VisionConstants.MODEL_ASSET_PATH).use { input ->
            FileOutputStream(tmpFile).use { output ->
                input.copyTo(output, bufferSize = 64 * 1024)
            }
        }
        if (outFile.exists()) outFile.delete()
        if (!tmpFile.renameTo(outFile)) {
            tmpFile.delete()
            throw IllegalStateException("Failed to finalize extracted ONNX model file.")
        }
        tmpHashFile.writeText(assetHash, Charsets.UTF_8)
        if (hashFile.exists()) hashFile.delete()
        if (!tmpHashFile.renameTo(hashFile)) {
            tmpHashFile.delete()
            hashFile.writeText(assetHash, Charsets.UTF_8)
        }
        return outFile
    }

    private fun computeAssetSha256(context: Context, assetPath: String): String {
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

    override fun close() {
        synchronized(lock) {
            closed = true
            try {
                session?.close()
            } catch (_: Throwable) {
                // ignore close errors during teardown
            } finally {
                session = null
                env = null
                available = false
                initialized = true
            }
        }
    }
}
