package com.aquascan.mobile.vision

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import ai.onnxruntime.TensorInfo
import android.content.Context
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgproc.Imgproc
import java.io.Closeable
import java.nio.FloatBuffer
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * YOLO11s-seg batch fish segmenter (1 class: tilapia) on ONNX Runtime.
 *
 * Mirrors `letterbox()` / `decode_seg()` in scripts/export_seg_onnx.py, which is checked against Ultralytics
 * PyTorch predict(): letterbox 640 (pad 114) -> outputs [1,37,N] (cx,cy,w,h, score, 32 coeffs) and
 * [1,32,160,160] prototypes -> score >= segConf -> top 300 -> greedy NMS (IoU 0.55) -> giant-blob sanity
 * guard -> first 50 -> per-fish mask logits sampled straight into crop pixels, cut to the box, > 0. Fish
 * with an empty mask are dropped, as Ultralytics does. Loaded lazily on the first batch photo, so
 * single-fish mode never pays for it.
 */
internal class OnnxBatchSegmenter(private val context: Context) : Closeable {

    private class Letterbox(val data: FloatArray, val gain: Double, val padX: Double, val padY: Double)

    private val lock = Any()
    private var env: OrtEnvironment? = null
    private var session: OrtSession? = null
    private var inputName: String = "images"
    private var numAnchors = 0
    private var protoH = 0
    private var protoW = 0
    private var initialized = false
    private var available = false
    private var closed = false
    private var loadError: String? = null

    fun isAvailable(): Boolean {
        ensureLoaded()
        return available
    }

    fun loadError(): String? {
        ensureLoaded()
        return loadError
    }

    private fun ensureLoaded() {
        synchronized(lock) {
            if (closed || initialized) return
            initialized = true
            try {
                val modelFile = ModelAssetCache.extract(context, VisionConstants.SEG_MODEL_ASSET_PATH)
                val ortEnv = OrtEnvironment.getEnvironment()
                val ortSession = OrtSession.SessionOptions().apply {
                    setIntraOpNumThreads(2)
                    setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
                }.use { opt -> ortEnv.createSession(modelFile.absolutePath, opt) }
                try {
                    val firstInput = ortSession.inputInfo.entries.firstOrNull()
                        ?: throw IllegalStateException("ONNX model has no inputs.")
                    val inShape = (firstInput.value.info as? TensorInfo)?.shape
                        ?: throw IllegalStateException("ONNX input is not a tensor.")
                    val sz = VisionConstants.IMGSZ.toLong()
                    if (!inShape.contentEquals(longArrayOf(1L, 3L, sz, sz))) {
                        throw IllegalStateException("Unexpected ONNX input shape: ${inShape.contentToString()}")
                    }
                    val outShapes = ortSession.outputInfo.values.mapNotNull { (it.info as? TensorInfo)?.shape }
                    val preds = outShapes.firstOrNull { it.size == 3 }
                    val protos = outShapes.firstOrNull { it.size == 4 }
                    val coeffs = VisionConstants.SEG_NUM_COEFFS.toLong()
                    if (preds == null || protos == null || preds[0] != 1L || preds[1] != 5L + coeffs ||
                        preds[2] <= 0L || protos[0] != 1L || protos[1] != coeffs || protos[2] <= 0L || protos[3] <= 0L
                    ) {
                        throw IllegalStateException("Unexpected ONNX seg outputs: ${outShapes.map { it.contentToString() }}")
                    }
                    numAnchors = preds[2].toInt()
                    protoH = protos[2].toInt()
                    protoW = protos[3].toInt()
                    inputName = firstInput.key
                } catch (exc: Throwable) {
                    ortSession.close()
                    throw exc
                }
                env = ortEnv
                session = ortSession
                available = true
                loadError = null
            } catch (exc: Throwable) {
                available = false
                loadError = "Could not load batch model: ${exc.message ?: exc.javaClass.simpleName}"
            }
        }
    }

    /** Segment every tilapia in a BGR photo. The caller must close the returned [SegOutput]. */
    fun segment(imgBgr: Mat, segConf: Double): SegOutput {
        ensureLoaded()
        if (!available || imgBgr.empty()) return SegOutput(emptyList(), 0)
        val lb = letterbox(imgBgr)
        val outputs = infer(lb.data) ?: return SegOutput(emptyList(), 0)
        return decode(outputs.first, outputs.second, lb, imgBgr.cols(), imgBgr.rows(), segConf)
    }

    private fun letterbox(img: Mat): Letterbox {
        val sz = VisionConstants.IMGSZ
        val w = img.cols()
        val h = img.rows()
        val gain = min(sz.toDouble() / h, sz.toDouble() / w)
        // Math.rint rounds half to even, as Python's round() in Ultralytics LetterBox.
        val newW = Math.rint(w * gain).toInt()
        val newH = Math.rint(h * gain).toInt()
        val dw = (sz - newW) / 2.0
        val dh = (sz - newH) / 2.0
        val top = Math.rint(dh - 0.1).toInt()
        val bottom = Math.rint(dh + 0.1).toInt()
        val left = Math.rint(dw - 0.1).toInt()
        val right = Math.rint(dw + 0.1).toInt()

        val resized = Mat()
        val padded = Mat()
        val rgb = Mat()
        val planeSize = sz * sz
        val data = FloatArray(3 * planeSize)
        try {
            if (newW != w || newH != h) {
                Imgproc.resize(img, resized, Size(newW.toDouble(), newH.toDouble()), 0.0, 0.0, Imgproc.INTER_LINEAR)
            } else {
                img.copyTo(resized)
            }
            val pad = VisionConstants.SEG_PAD_VALUE
            Core.copyMakeBorder(resized, padded, top, bottom, left, right, Core.BORDER_CONSTANT, Scalar(pad, pad, pad))
            Imgproc.cvtColor(padded, rgb, Imgproc.COLOR_BGR2RGB)
            check(rgb.rows() == sz && rgb.cols() == sz) { "Letterbox produced ${rgb.cols()}x${rgb.rows()}" }
            val pixels = ByteArray(planeSize * 3)
            rgb.get(0, 0, pixels)
            var p = 0
            for (i in 0 until planeSize) {
                data[i] = (pixels[p].toInt() and 0xFF) / 255.0f
                data[planeSize + i] = (pixels[p + 1].toInt() and 0xFF) / 255.0f
                data[2 * planeSize + i] = (pixels[p + 2].toInt() and 0xFF) / 255.0f
                p += 3
            }
        } finally {
            rgb.release()
            padded.release()
            resized.release()
        }
        return Letterbox(data, gain, left.toDouble(), top.toDouble())
    }

    /** Runs the model; returns (preds [37*N], protos [32*160*160]) copied out of the native tensors. */
    private fun infer(data: FloatArray): Pair<FloatArray, FloatArray>? {
        synchronized(lock) {
            val ortEnv = env ?: return null
            val ortSession = session ?: return null
            val sz = VisionConstants.IMGSZ.toLong()
            OnnxTensor.createTensor(ortEnv, FloatBuffer.wrap(data), longArrayOf(1L, 3L, sz, sz)).use { input ->
                ortSession.run(mapOf(inputName to input)).use { result ->
                    var preds: FloatArray? = null
                    var protos: FloatArray? = null
                    for (entry in result) {
                        val tensor = entry.value as? OnnxTensor ?: continue
                        val buf = tensor.floatBuffer
                        val arr = FloatArray(buf.remaining())
                        buf.get(arr)
                        when (tensor.info.shape.size) {
                            3 -> preds = arr
                            4 -> protos = arr
                        }
                    }
                    val p = preds ?: return null
                    val q = protos ?: return null
                    return Pair(p, q)
                }
            }
        }
    }

    private fun decode(
        preds: FloatArray,
        protos: FloatArray,
        lb: Letterbox,
        imgW: Int,
        imgH: Int,
        segConf: Double,
    ): SegOutput {
        val n = numAnchors
        val scoreRow = 4 * n
        // Compare in float32, as NumPy does in decode_seg(): a score of exactly float32(segConf) is kept.
        val minScore = segConf.toFloat()
        val candidates = (0 until n).filter { preds[scoreRow + it] >= minScore }
            .sortedByDescending { preds[scoreRow + it] }
            .take(VisionConstants.SEG_PRE_NMS_MAX)
        val lbBoxes = HashMap<Int, DoubleArray>(candidates.size * 2)
        for (a in candidates) {
            val cx = preds[a].toDouble()
            val cy = preds[n + a].toDouble()
            val bw = preds[2 * n + a].toDouble()
            val bh = preds[3 * n + a].toDouble()
            lbBoxes[a] = doubleArrayOf(cx - bw / 2.0, cy - bh / 2.0, cx + bw / 2.0, cy + bh / 2.0)
        }
        val remaining = candidates.toMutableList()
        val kept = ArrayList<Int>()
        while (remaining.isNotEmpty()) {
            val best = remaining.removeAt(0)
            kept.add(best)
            val bb = lbBoxes.getValue(best)
            remaining.removeAll { iou(bb, lbBoxes.getValue(it)) >= VisionConstants.SEG_NMS_IOU }
        }

        val boxes = kept.map { a ->
            val lbb = lbBoxes.getValue(a)
            doubleArrayOf(
                ((lbb[0] - lb.padX) / lb.gain).coerceIn(0.0, imgW.toDouble()),
                ((lbb[1] - lb.padY) / lb.gain).coerceIn(0.0, imgH.toDouble()),
                ((lbb[2] - lb.padX) / lb.gain).coerceIn(0.0, imgW.toDouble()),
                ((lbb[3] - lb.padY) / lb.gain).coerceIn(0.0, imgH.toDouble()),
            )
        }

        val cachedMasks = HashMap<Int, Pair<Rect, Mat>>()
        val fish = ArrayList<SegFish>()
        try {
            val filtered = filterGiantBlobs(boxes, imgW, imgH) { i ->
                val box = boxes[i]
                val rect = cropRect(box, imgW, imgH)
                if (rect.width <= 0 || rect.height <= 0) {
                    0
                } else {
                    val mask = cropMask(preds, protos, kept[i], lb, rect, box)
                    var maskOwned = false
                    try {
                        val fg = Core.countNonZero(mask)
                        if (fg.toDouble() / boxArea(box) >= VisionConstants.GIANT_BLOB_FILL_RATIO) {
                            val prev = cachedMasks.put(i, Pair(rect, mask))
                            maskOwned = true
                            prev?.second?.release()
                        }
                        fg
                    } finally {
                        if (!maskOwned) mask.release()
                    }
                }
            }

            for (i in filtered.take(VisionConstants.MAX_BATCH_FISH)) {
                val a = kept[i]
                val box = boxes[i]
                val cached = cachedMasks.remove(i)
                val rect: Rect
                val mask: Mat
                if (cached != null) {
                    rect = cached.first
                    mask = cached.second
                } else {
                    rect = cropRect(box, imgW, imgH)
                    if (rect.width <= 0 || rect.height <= 0) continue
                    mask = cropMask(preds, protos, a, lb, rect, box)
                }
                var transferred = false
                try {
                    if (Core.countNonZero(mask) == 0) continue
                    fish.add(SegFish(box, preds[scoreRow + a].toDouble(), rect, mask))
                    transferred = true
                } finally {
                    if (!transferred) mask.release()
                }
            }
            return SegOutput(fish, filtered.size)
        } catch (exc: Throwable) {
            for (f in fish) f.cropMask.release()
            throw exc
        } finally {
            for ((_, m) in cachedMasks.values) m.release()
            cachedMasks.clear()
        }
    }

    /** Mask of one fish at crop size (CV_8U 0/255); see `crop_mask_logits()` in export_seg_onnx.py. */
    private fun cropMask(
        preds: FloatArray,
        protos: FloatArray,
        anchor: Int,
        lb: Letterbox,
        rect: Rect,
        box: DoubleArray,
    ): Mat {
        val plane = protoH * protoW
        val logits = FloatArray(plane)
        for (k in 0 until VisionConstants.SEG_NUM_COEFFS) {
            val c = preds[(5 + k) * numAnchors + anchor]
            val base = k * plane
            for (i in 0 until plane) logits[i] += c * protos[base + i]
        }

        // Allocate every Mat inside the try so any allocation failure still releases earlier Mats.
        var logitMat: Mat? = null
        var affine: Mat? = null
        var sampled: Mat? = null
        var binary: Mat? = null
        var mask8: Mat? = null
        var keep: Mat? = null
        var out: Mat? = null
        try {
            logitMat = Mat(protoH, protoW, CvType.CV_32F)
            affine = Mat(2, 3, CvType.CV_64F)
            sampled = Mat()
            binary = Mat()
            mask8 = Mat()
            keep = Mat(rect.height, rect.width, CvType.CV_8U)
            out = Mat()
            keep.setTo(Scalar(0.0)).release()
            logitMat.put(0, 0, logits)
            val toProto = protoW.toDouble() / VisionConstants.IMGSZ
            val s = lb.gain * toProto
            affine.put(
                0, 0,
                s, 0.0, ((rect.x + 0.5) * lb.gain + lb.padX) * toProto - 0.5,
                0.0, s, ((rect.y + 0.5) * lb.gain + lb.padY) * toProto - 0.5,
            )
            Imgproc.warpAffine(
                logitMat, sampled, affine, Size(rect.width.toDouble(), rect.height.toDouble()),
                Imgproc.INTER_LINEAR or Imgproc.WARP_INVERSE_MAP, Core.BORDER_REPLICATE,
            )
            Imgproc.threshold(sampled, binary, 0.0, 255.0, Imgproc.THRESH_BINARY)
            binary.convertTo(mask8, CvType.CV_8U)

            val bx0 = (floor(box[0]).toInt() - rect.x).coerceIn(0, rect.width)
            val by0 = (floor(box[1]).toInt() - rect.y).coerceIn(0, rect.height)
            val bx1 = (ceil(box[2]).toInt() - rect.x).coerceIn(0, rect.width)
            val by1 = (ceil(box[3]).toInt() - rect.y).coerceIn(0, rect.height)
            if (bx1 > bx0 && by1 > by0) {
                val inside = keep.submat(by0, by1, bx0, bx1)
                try {
                    inside.setTo(Scalar(255.0)).release()
                } finally {
                    inside.release()
                }
            }
            Core.bitwise_and(mask8, keep, out)
            return out
        } catch (exc: Throwable) {
            out?.release()
            throw exc
        } finally {
            keep?.release()
            mask8?.release()
            binary?.release()
            sampled?.release()
            affine?.release()
            logitMat?.release()
        }
    }

    private fun cropRect(box: DoubleArray, imgW: Int, imgH: Int): Rect {
        val pad = VisionConstants.CROP_PAD
        val bw = box[2] - box[0]
        val bh = box[3] - box[1]
        val x0 = floor(max(0.0, box[0] - pad * bw)).toInt()
        val y0 = floor(max(0.0, box[1] - pad * bh)).toInt()
        val x1 = ceil(min(imgW.toDouble(), box[2] + pad * bw)).toInt()
        val y1 = ceil(min(imgH.toDouble(), box[3] + pad * bh)).toInt()
        return Rect(x0, y0, max(0, x1 - x0), max(0, y1 - y0))
    }

    private fun iou(a: DoubleArray, b: DoubleArray): Double {
        val inter = max(0.0, min(a[2], b[2]) - max(a[0], b[0])) * max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
        val union = max(0.0, a[2] - a[0]) * max(0.0, a[3] - a[1]) + max(0.0, b[2] - b[0]) * max(0.0, b[3] - b[1]) - inter
        return if (union > 0.0) inter / union else 0.0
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

    companion object {
        internal fun boxArea(box: DoubleArray): Double =
            max(0.0, box[2] - box[0]) * max(0.0, box[3] - box[1])

        internal fun interArea(a: DoubleArray, b: DoubleArray): Double =
            max(0.0, min(a[2], b[2]) - max(a[0], b[0])) * max(0.0, min(a[3], b[3]) - max(a[1], b[1]))

        /**
         * Returns indices of post-NMS detections passing the giant-blob sanity guard, applied
         * before the MAX_BATCH_FISH cap. Mirrors `filter_giant_blobs()` in segmentation.py and
         * scripts/export_seg_onnx.py.
         */
        internal fun filterGiantBlobs(
            boxes: List<DoubleArray>,
            imgW: Int,
            imgH: Int,
            maskForegroundPixels: (Int) -> Int,
        ): List<Int> {
            val n = boxes.size
            val imgArea = imgW.toDouble() * imgH.toDouble()
            val areas = DoubleArray(n) { boxArea(boxes[it]) }
            val kept = ArrayList<Int>(n)
            for (i in 0 until n) {
                val areaM = areas[i]
                val boxM = boxes[i]
                var contained = 0
                var mergedWrap = false
                for (j in 0 until n) {
                    if (j == i) continue
                    val areaS = areas[j]
                    if (areaS > 0.0 && areaS < areaM) {
                        if (interArea(boxes[j], boxM) / areaS >= VisionConstants.GIANT_BLOB_CONTAIN_RATIO) {
                            contained++
                            if (contained >= VisionConstants.GIANT_BLOB_MIN_CONTAINED) {
                                mergedWrap = true
                                break
                            }
                        }
                    }
                }
                if (mergedWrap) continue
                if (
                    n >= VisionConstants.GIANT_BLOB_MIN_DETECTIONS &&
                    imgArea > 0.0 &&
                    areaM > 0.0 &&
                    areaM / imgArea > VisionConstants.GIANT_BLOB_AREA_RATIO
                ) {
                    val fgPixels = maskForegroundPixels(i)
                    if (fgPixels.toDouble() / areaM < VisionConstants.GIANT_BLOB_FILL_RATIO) {
                        continue
                    }
                }
                kept.add(i)
            }
            return kept
        }
    }
}
