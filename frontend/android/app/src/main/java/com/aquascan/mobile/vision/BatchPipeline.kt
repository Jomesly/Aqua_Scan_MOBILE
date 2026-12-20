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
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Batch photo mode: tilapia identification and counting ONLY, mirroring `process_batch_photo()` in
 * backend/tilapiers/vision/pipeline.py. OnnxBatchSegmenter finds every tilapia (box + mask); there is no
 * per-fish lesion screening here (that stays in single-fish mode, VisionPipeline.processPhoto).
 * The annotated JPEG outlines every fish in aqua and numbers it at its mask centroid.
 * Every Mat is released in try/finally; crop masks are owned by the SegOutput and released by its close().
 */
internal object BatchPipeline {

    private class Counted(val fish: SegFish, val index: Int)

    fun processBatchPhoto(
        photoFile: File,
        annotatedFile: File,
        segConf: Double,
        segmenter: OnnxBatchSegmenter,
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
                return finishBatchPhoto(img, q, seg, segConf, annotatedFile)
            }
        } finally {
            img.release()
        }
    }

    internal fun finishBatchPhoto(
        img: Mat,
        q: QualityResult,
        seg: SegOutput,
        segConf: Double,
        annotatedFile: File,
    ): BatchResult {
        val reasons = ArrayList<String>()
        for (r in q.reasons) reasons.add("Quality note: $r")
        val segPct = (segConf * 100.0).roundToInt()
        if (seg.fish.isEmpty()) {
            reasons.add("No tilapia found above the batch threshold ($segPct%): spread the fish out on a plain surface and retake.")
        }
        if (seg.foundBeforeCap > VisionConstants.MAX_BATCH_FISH) {
            reasons.add("Showing the ${VisionConstants.MAX_BATCH_FISH} clearest fish of ${seg.foundBeforeCap} found.")
        }

        val counted = readingOrder(seg.fish, img.rows()).mapIndexed { i, f -> Counted(f, i + 1) }
        val annotated = annotateAndSave(img, counted, annotatedFile)
        val fish = counted.map { c ->
            val conf = VisionConstants.roundTo(c.fish.segConf, 4)
            BatchFish(
                index = c.index,
                box = DoubleArray(4) { k -> VisionConstants.roundTo(c.fish.box[k], 1) },
                segConf = conf,
                cls = VisionConstants.BATCH_CLASS,
                conf = conf,
                status = VisionConstants.STATUS_COUNTED,
            )
        }
        return BatchResult(ok = true, reasons = reasons, quality = q, fish = fish, annotated = annotated)
    }

    /** Top-to-bottom in six horizontal bands, then left to right. */
    private fun readingOrder(fish: List<SegFish>, imgH: Int): List<SegFish> {
        val band = max(1.0, imgH / 6.0)
        return fish.sortedWith(
            compareBy<SegFish>({ floor(((it.box[1] + it.box[3]) / 2.0) / band) }, { (it.box[0] + it.box[2]) / 2.0 }),
        )
    }

    /** Centroid of the fish mask in photo px; the box centre when the mask is empty. */
    private fun maskCentroid(f: SegFish): Pair<Double, Double> {
        val m = Imgproc.moments(f.cropMask, true)
        return if (m.m00 > 0.0) {
            Pair(f.cropRect.x + m.m10 / m.m00, f.cropRect.y + m.m01 / m.m00)
        } else {
            Pair((f.box[0] + f.box[2]) / 2.0, (f.box[1] + f.box[3]) / 2.0)
        }
    }

    /** Tag rectangle [x0, y0, x1, y1) in annotated-image px. */
    internal class TagRect(val x0: Int, val y0: Int, val x1: Int, val y1: Int) {
        fun overlaps(o: TagRect): Boolean = x0 < o.x1 && o.x0 < x1 && y0 < o.y1 && o.y0 < y1
    }

    /**
     * Tags centred on each fish, clamped inside the image. A tag that would overlap an earlier one moves
     * down/up in steps of its own height (+2 px) until clear; after 8 tries it keeps its first position.
     * Mirrors `place_tags()` in pipeline.py.
     */
    internal fun placeTags(
        centres: List<Pair<Double, Double>>,
        sizes: List<Pair<Int, Int>>,
        imgW: Int,
        imgH: Int,
    ): List<TagRect> {
        val placed = ArrayList<TagRect>()
        for (i in centres.indices) {
            val (cx, cy) = centres[i]
            val w = min(sizes[i].first, imgW)
            val h = min(sizes[i].second, imgH)
            fun at(dy: Int): TagRect {
                val x0 = min(max(Math.rint(cx - w / 2.0).toInt(), 0), imgW - w)
                val y0 = min(max(Math.rint(cy - h / 2.0 + dy).toInt(), 0), imgH - h)
                return TagRect(x0, y0, x0 + w, y0 + h)
            }
            var pick = at(0)
            val step = h + 2
            for (k in 0..8) {
                val dy = if (k == 0) 0 else ((k + 1) / 2) * step * (if (k % 2 == 1) 1 else -1)
                val cand = at(dy)
                if (placed.none { it.overlaps(cand) }) {
                    pick = cand
                    break
                }
            }
            placed.add(pick)
        }
        return placed
    }

    private fun annotateAndSave(work: Mat, counted: List<Counted>, annotatedFile: File): Boolean {
        val longSide = max(work.rows(), work.cols())
        val s = when {
            longSide > 1280 -> 1280.0 / longSide.toDouble()
            longSide < 960 -> 960.0 / longSide.toDouble()
            else -> 1.0
        }
        // Allocate vis before the try and params inside it, so a failing allocation, resize or copy
        // still releases whatever was created.
        val vis = Mat()
        var params: MatOfInt? = null
        try {
            params = MatOfInt(Imgcodecs.IMWRITE_JPEG_QUALITY, 85)
            if (s != 1.0) {
                val interp = if (s > 1.0) Imgproc.INTER_CUBIC else Imgproc.INTER_AREA
                val dstW = max(1, (work.cols() * s).roundToInt())
                val dstH = max(1, (work.rows() * s).roundToInt())
                Imgproc.resize(work, vis, Size(dstW.toDouble(), dstH.toDouble()), 0.0, 0.0, interp)
            } else {
                work.copyTo(vis)
            }
            for (c in counted) drawOutline(vis, c, s)
            // Tags last, at each fish's mask centroid, so no outline crosses a number and neighbours do not pile up.
            val texts = counted.map { "#${it.index}" }
            val metrics = texts.map { tagMetrics(it) }
            val centres = counted.map { c -> maskCentroid(c.fish).let { (x, y) -> Pair(x * s, y * s) } }
            val rects = placeTags(centres, metrics.map { Pair(it[0], it[1]) }, vis.cols(), vis.rows())
            for (i in texts.indices) drawTag(vis, texts[i], rects[i], metrics[i][2])
            return Imgcodecs.imwrite(annotatedFile.absolutePath, vis, params)
        } finally {
            params?.release()
            vis.release()
        }
    }

    private fun drawOutline(vis: Mat, c: Counted, s: Double) {
        val contours = ArrayList<MatOfPoint>()
        val hierarchy = Mat()
        val scaled = ArrayList<MatOfPoint>()
        try {
            Imgproc.findContours(c.fish.cropMask, contours, hierarchy, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_SIMPLE)
            val ox = c.fish.cropRect.x
            val oy = c.fish.cropRect.y
            for (ct in contours) {
                val pts = ct.toArray().map { p -> Point((p.x + ox) * s, (p.y + oy) * s) }
                if (pts.size >= 2) scaled.add(MatOfPoint(*pts.toTypedArray()))
            }
            if (scaled.isNotEmpty()) {
                // Dark underlay, then aqua: the line reads on water, white trays and skin alike.
                Imgproc.polylines(vis, scaled, true, VisionConstants.OUTLINE_SHADOW, 5, Imgproc.LINE_AA)
                Imgproc.polylines(vis, scaled, true, VisionConstants.OUTLINE_COLOR, 3, Imgproc.LINE_AA)
            }
        } finally {
            for (m in scaled) m.release()
            for (m in contours) m.release()
            hierarchy.release()
        }
    }

    /** [width, height, baseline] of a tag box for [text]; matches `_tag_size()` in pipeline.py. */
    private fun tagMetrics(text: String): IntArray {
        val baseLine = IntArray(1)
        val size = Imgproc.getTextSize(text, Imgproc.FONT_HERSHEY_SIMPLEX, VisionConstants.TAG_FONT_SCALE, 2, baseLine)
        return intArrayOf(size.width.toInt() + 10, size.height.toInt() + baseLine[0] + 8, baseLine[0])
    }

    private fun drawTag(img: Mat, text: String, r: TagRect, base: Int) {
        val white = Scalar(255.0, 255.0, 255.0)
        val tl = Point(r.x0.toDouble(), r.y0.toDouble())
        val br = Point((r.x1 - 1).toDouble(), (r.y1 - 1).toDouble())
        Imgproc.rectangle(img, tl, br, VisionConstants.TAG_COLOR, -1)
        Imgproc.rectangle(img, tl, br, white, 1)
        Imgproc.putText(
            img, text, Point((r.x0 + 5).toDouble(), (r.y1 - base - 4).toDouble()), Imgproc.FONT_HERSHEY_SIMPLEX,
            VisionConstants.TAG_FONT_SCALE, white, 2, Imgproc.LINE_AA,
        )
    }
}
