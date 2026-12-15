package com.aquascan.mobile.vision

import org.opencv.core.Mat
import org.opencv.core.MatOfInt
import org.opencv.core.MatOfPoint
import org.opencv.core.Point
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc
import java.io.File
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Batch photo mode, two stages, mirroring `process_batch_photo()` in backend/tilapiers/vision/pipeline.py:
 *   1. OnnxBatchSegmenter finds every tilapia (box + mask).
 *   2. Per fish: padded crop, Gaussian blur outside that fish's mask, then the unchanged OnnxScreener
 *      (yolov8s_best) screens the crop. Defect beats Healthy, as in single-fish mode.
 * The annotated JPEG outlines and numbers every fish, coloured by status.
 * Every Mat is released in try/finally; crop masks are owned by the SegOutput and released by its close().
 */
internal object BatchPipeline {

    private class Screened(val fish: SegFish, val index: Int, val cls: String?, val conf: Double?, val status: String)

    fun processBatchPhoto(
        photoFile: File,
        annotatedFile: File,
        segConf: Double,
        detConf: Double,
        segmenter: OnnxBatchSegmenter,
        screener: OnnxScreener,
    ): BatchResult {
        val img = VisionPipeline.loadBgrWithExif(photoFile)
        try {
            val q = VisionPipeline.assessQuality(img)
            val reasons = ArrayList<String>()
            for (r in q.reasons) reasons.add("Quality note: $r")

            if (!segmenter.isAvailable()) {
                reasons.add("Batch model unavailable: fish not counted.")
                val annotated = annotateAndSave(img, emptyList(), annotatedFile)
                return BatchResult(ok = true, reasons = reasons, quality = q, annotated = annotated)
            }

            segmenter.segment(img, segConf).use { seg ->
                val segPct = (segConf * 100.0).roundToInt()
                if (seg.fish.isEmpty()) {
                    reasons.add("No tilapia found above the batch threshold ($segPct%): spread the fish out on a plain surface and retake.")
                }
                if (seg.foundBeforeCap > VisionConstants.MAX_BATCH_FISH) {
                    reasons.add("Showing the ${VisionConstants.MAX_BATCH_FISH} clearest fish of ${seg.foundBeforeCap} found.")
                }
                val screenerReady = screener.isAvailable()
                if (!screenerReady && seg.fish.isNotEmpty()) {
                    reasons.add("Screening model unavailable: fish counted but not screened.")
                }

                val ordered = readingOrder(seg.fish, img.rows())
                val screened = ordered.mapIndexed { i, f ->
                    screenOne(img, f, i + 1, detConf, screener, screenerReady)
                }
                val unscreened = screened.count { it.status == VisionConstants.STATUS_NOT_SCREENED }
                if (screenerReady && unscreened > 0) {
                    val detPct = (detConf * 100.0).roundToInt()
                    reasons.add("$unscreened fish not screened: no fish class above the detection threshold ($detPct%) or too small.")
                }

                val annotated = annotateAndSave(img, screened, annotatedFile)
                val fish = screened.map { s ->
                    BatchFish(
                        index = s.index,
                        box = DoubleArray(4) { k -> VisionConstants.roundTo(s.fish.box[k], 1) },
                        segConf = VisionConstants.roundTo(s.fish.segConf, 4),
                        cls = s.cls,
                        conf = s.conf,
                        status = s.status,
                    )
                }
                return BatchResult(ok = true, reasons = reasons, quality = q, fish = fish, annotated = annotated)
            }
        } finally {
            img.release()
        }
    }

    /** Top-to-bottom in six horizontal bands, then left to right. */
    private fun readingOrder(fish: List<SegFish>, imgH: Int): List<SegFish> {
        val band = max(1.0, imgH / 6.0)
        return fish.sortedWith(
            compareBy<SegFish>({ floor(((it.box[1] + it.box[3]) / 2.0) / band) }, { (it.box[0] + it.box[2]) / 2.0 }),
        )
    }

    private fun screenOne(
        img: Mat,
        f: SegFish,
        index: Int,
        detConf: Double,
        screener: OnnxScreener,
        screenerReady: Boolean,
    ): Screened {
        val tooSmall = (f.box[2] - f.box[0]) < VisionConstants.MIN_CROP_PX ||
            (f.box[3] - f.box[1]) < VisionConstants.MIN_CROP_PX
        if (!screenerReady || tooSmall) {
            return Screened(f, index, null, null, VisionConstants.STATUS_NOT_SCREENED)
        }
        val crop = img.submat(f.cropRect)
        val focused = Mat()
        try {
            val k = VisionConstants.BLUR_KSIZE.toDouble()
            Imgproc.GaussianBlur(crop, focused, Size(k, k), 0.0)
            crop.copyTo(focused, f.cropMask) // sharp fish, blurred surroundings
            val dets = screener.predict(focused, detConf)
            val disease = dets.filter { it.cls != VisionConstants.HEALTHY }
            val best = disease.ifEmpty { dets }.maxByOrNull { it.conf }
                ?: return Screened(f, index, null, null, VisionConstants.STATUS_NOT_SCREENED)
            val status = if (best.cls == VisionConstants.HEALTHY) VisionConstants.STATUS_HEALTHY else VisionConstants.STATUS_FLAGGED
            return Screened(f, index, best.cls, best.conf, status)
        } finally {
            focused.release()
            crop.release()
        }
    }

    private fun annotateAndSave(work: Mat, screened: List<Screened>, annotatedFile: File): Boolean {
        val longSide = max(work.rows(), work.cols())
        val s = when {
            longSide > 1280 -> 1280.0 / longSide.toDouble()
            longSide < 960 -> 960.0 / longSide.toDouble()
            else -> 1.0
        }
        // Allocate both native objects before the try, then fill vis inside it, so a failing
        // resize/copy still releases them.
        val vis = Mat()
        val params = MatOfInt(Imgcodecs.IMWRITE_JPEG_QUALITY, 85)
        try {
            if (s != 1.0) {
                val interp = if (s > 1.0) Imgproc.INTER_CUBIC else Imgproc.INTER_AREA
                val dstW = max(1, (work.cols() * s).roundToInt())
                val dstH = max(1, (work.rows() * s).roundToInt())
                Imgproc.resize(work, vis, Size(dstW.toDouble(), dstH.toDouble()), 0.0, 0.0, interp)
            } else {
                work.copyTo(vis)
            }
            for (sc in screened) drawOutline(vis, sc, s)
            // Tags last, so no outline crosses a number.
            for (sc in screened) {
                val color = VisionConstants.STATUS_COLORS[sc.status] ?: VisionConstants.DEFAULT_COLOR
                drawTag(vis, "#${sc.index}", (sc.fish.box[0] * s).toInt(), (sc.fish.box[1] * s).toInt(), color)
            }
            return Imgcodecs.imwrite(annotatedFile.absolutePath, vis, params)
        } finally {
            params.release()
            vis.release()
        }
    }

    private fun drawOutline(vis: Mat, sc: Screened, s: Double) {
        val color = VisionConstants.STATUS_COLORS[sc.status] ?: VisionConstants.DEFAULT_COLOR
        val contours = ArrayList<MatOfPoint>()
        val hierarchy = Mat()
        val scaled = ArrayList<MatOfPoint>()
        try {
            Imgproc.findContours(sc.fish.cropMask, contours, hierarchy, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE)
            val ox = sc.fish.cropRect.x
            val oy = sc.fish.cropRect.y
            for (c in contours) {
                val pts = c.toArray().map { p -> Point((p.x + ox) * s, (p.y + oy) * s) }
                if (pts.size >= 2) scaled.add(MatOfPoint(*pts.toTypedArray()))
            }
            if (scaled.isNotEmpty()) Imgproc.polylines(vis, scaled, true, color, 3, Imgproc.LINE_AA)
        } finally {
            for (m in scaled) m.release()
            for (m in contours) m.release()
            hierarchy.release()
        }
    }

    private fun drawTag(img: Mat, text: String, x: Int, y: Int, color: Scalar) {
        val baseLine = IntArray(1)
        val size = Imgproc.getTextSize(text, Imgproc.FONT_HERSHEY_SIMPLEX, 0.8, 2, baseLine)
        val tw = size.width.toInt()
        val th = size.height.toInt()
        val base = baseLine[0]
        val ty = if (y - th - base - 6 >= 0) y - 6 else y + th + 8
        Imgproc.rectangle(
            img,
            Point(x.toDouble(), (ty - th - 4).toDouble()),
            Point((x + tw + 8).toDouble(), (ty + base).toDouble()),
            color,
            -1,
        )
        Imgproc.putText(
            img, text, Point((x + 4).toDouble(), ty.toDouble()), Imgproc.FONT_HERSHEY_SIMPLEX, 0.8,
            Scalar(255.0, 255.0, 255.0), 2, Imgproc.LINE_AA,
        )
    }
}
