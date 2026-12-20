package com.aquascan.mobile.vision

import androidx.exifinterface.media.ExifInterface
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfDouble
import org.opencv.core.MatOfInt
import org.opencv.core.Point
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc
import java.io.File
import java.io.IOException
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Full on-device OpenCV + YOLOv8s screening pipeline mirroring:
 *   backend/tilapiers/vision/{quality,screening,pipeline}.py
 * There is no sampling board: the whole photo is screened directly.
 *
 * Every intermediate OpenCV Mat is released deterministically in try/finally blocks.
 */
internal object VisionPipeline {

    fun processPhoto(
        photoFile: File,
        annotatedFile: File,
        detConf: Double,
        screener: OnnxScreener,
    ): PipelineResult {
        val img = loadBgrWithExif(photoFile)
        try {
            val q = assessQuality(img)
            val screenerAvailable = screener.isAvailable()
            val dets = if (screenerAvailable) screener.predict(img, detConf) else emptyList()
            return finishSinglePhoto(img, q, dets, screenerAvailable, detConf, annotatedFile)
        } finally {
            img.release()
        }
    }

    internal fun finishSinglePhoto(
        img: Mat,
        q: QualityResult,
        dets: List<Detection>,
        screenerAvailable: Boolean,
        detConf: Double,
        annotatedFile: File,
    ): PipelineResult {
        // No sampling board: quality problems are notes and the whole photo is screened.
        val reasons = ArrayList<String>()
        for (r in q.reasons) reasons.add("Quality note: $r")

        if (!screenerAvailable) {
            reasons.add("Screening model unavailable: fish not screened.")
        } else if (dets.isEmpty()) {
            val pct = (detConf * 100.0).roundToInt()
            reasons.add("No fish class above the detection threshold ($pct%): fish not screened.")
        }

        // Defect wins over Healthy (paper Step 10).
        val disease = dets.filter { it.cls != VisionConstants.HEALTHY }
        val best = (disease.ifEmpty { dets }).maxByOrNull { it.conf }
        val top = best?.let { TopDetection(cls = it.cls, conf = it.conf) }

        val annotated = annotateAndSave(img, dets, best, annotatedFile)

        return PipelineResult(
            ok = true,
            reasons = reasons,
            quality = q,
            detections = dets,
            top = top,
            annotated = annotated,
        )
    }

    internal fun loadBgrWithExif(file: File): Mat {
        // Ignore OpenCV's built-in EXIF auto-rotation so ExifInterface applies it once deterministically.
        val flags = Imgcodecs.IMREAD_COLOR or Imgcodecs.IMREAD_IGNORE_ORIENTATION
        val raw = Imgcodecs.imread(file.absolutePath, flags)
        if (raw.empty()) {
            raw.release()
            throw IOException("Could not decode image at photoPath.")
        }
        val orientation = try {
            ExifInterface(file.absolutePath).getAttributeInt(
                ExifInterface.TAG_ORIENTATION,
                ExifInterface.ORIENTATION_NORMAL,
            )
        } catch (_: Throwable) {
            ExifInterface.ORIENTATION_NORMAL
        }
        if (orientation == ExifInterface.ORIENTATION_NORMAL || orientation == ExifInterface.ORIENTATION_UNDEFINED) {
            return raw
        }

        val rotated = Mat()
        var tmp: Mat? = null
        try {
            when (orientation) {
                ExifInterface.ORIENTATION_ROTATE_90 -> Core.rotate(raw, rotated, Core.ROTATE_90_CLOCKWISE)
                ExifInterface.ORIENTATION_ROTATE_180 -> Core.rotate(raw, rotated, Core.ROTATE_180)
                ExifInterface.ORIENTATION_ROTATE_270 -> Core.rotate(raw, rotated, Core.ROTATE_90_COUNTERCLOCKWISE)
                ExifInterface.ORIENTATION_FLIP_HORIZONTAL -> Core.flip(raw, rotated, 1)
                ExifInterface.ORIENTATION_FLIP_VERTICAL -> Core.flip(raw, rotated, 0)
                ExifInterface.ORIENTATION_TRANSPOSE -> Core.transpose(raw, rotated)
                ExifInterface.ORIENTATION_TRANSVERSE -> {
                    tmp = Mat()
                    Core.transpose(raw, tmp)
                    Core.flip(tmp, rotated, -1)
                }
                else -> return raw
            }
            raw.release()
            return rotated
        } catch (exc: Throwable) {
            rotated.release()
            raw.release()
            throw exc
        } finally {
            tmp?.release()
        }
    }

    internal fun assessQuality(imgBgr: Mat): QualityResult {
        val h = imgBgr.rows()
        val w = imgBgr.cols()
        val scale = VisionConstants.QUALITY_MAX_SIDE.toDouble() / max(h, w).toDouble()
        val ownsSmall = scale < 1.0
        val small = if (ownsSmall) Mat() else imgBgr
        val gray = Mat()
        val lap = Mat()
        val mean = MatOfDouble()
        val stddev = MatOfDouble()

        try {
            if (ownsSmall) {
                val sw = max(1, (w * scale).toInt())
                val sh = max(1, (h * scale).toInt())
                Imgproc.resize(imgBgr, small, Size(sw.toDouble(), sh.toDouble()))
            }

            Imgproc.cvtColor(small, gray, Imgproc.COLOR_BGR2GRAY)
            Imgproc.Laplacian(gray, lap, CvType.CV_64F)
            Core.meanStdDev(lap, mean, stddev)
            val sd = stddev.get(0, 0)?.get(0) ?: 0.0
            val sharp = sd * sd
            val bright = Core.mean(gray).`val`[0]

            val totalPx = small.rows() * small.cols()
            val bgrBytes = ByteArray(totalPx * 3)
            small.get(0, 0, bgrBytes)
            var glareCount = 0
            var idx = 0
            while (idx < bgrBytes.size) {
                val b = bgrBytes[idx].toInt() and 0xFF
                val g = bgrBytes[idx + 1].toInt() and 0xFF
                val r = bgrBytes[idx + 2].toInt() and 0xFF
                if (b >= 250 && g >= 250 && r >= 250) glareCount++
                idx += 3
            }
            val glare = if (totalPx > 0) glareCount.toDouble() / totalPx.toDouble() else 0.0

            val reasons = ArrayList<String>()
            if (sharp < VisionConstants.SHARPNESS_MIN) {
                reasons.add("Photo is blurry: hold the phone steady on the stand and tap to focus on the fish.")
            }
            if (bright < VisionConstants.BRIGHTNESS_MIN) {
                reasons.add("Photo is too dark: move out of deep shade.")
            } else if (bright > VisionConstants.BRIGHTNESS_MAX) {
                reasons.add("Photo is too bright: shade the fish from direct sun.")
            }
            if (glare > VisionConstants.GLARE_MAX_SHARE) {
                reasons.add("Strong glare on the fish: tilt the phone or shade the fish to remove reflections.")
            }
            return QualityResult(
                ok = reasons.isEmpty(),
                sharpness = VisionConstants.roundTo(sharp, 1),
                brightness = VisionConstants.roundTo(bright, 1),
                glareShare = VisionConstants.roundTo(glare, 4),
                reasons = reasons,
            )
        } finally {
            stddev.release()
            mean.release()
            lap.release()
            gray.release()
            if (ownsSmall) small.release()
        }
    }

    private fun annotateAndSave(
        work: Mat,
        dets: List<Detection>,
        best: Detection?,
        annotatedFile: File,
    ): Boolean {
        val longSide = max(work.rows(), work.cols())
        val s = when {
            longSide > 1280 -> 1280.0 / longSide.toDouble()
            longSide < 960 -> 960.0 / longSide.toDouble()
            else -> 1.0
        }

        val vis = if (s != 1.0) {
            Mat().also { dst ->
                val interp = if (s > 1.0) Imgproc.INTER_CUBIC else Imgproc.INTER_AREA
                val dstW = max(1, (work.cols() * s).roundToInt())
                val dstH = max(1, (work.rows() * s).roundToInt())
                Imgproc.resize(work, dst, Size(dstW.toDouble(), dstH.toDouble()), 0.0, 0.0, interp)
            }
        } else {
            work.clone()
        }
        val params = MatOfInt(Imgcodecs.IMWRITE_JPEG_QUALITY, 85)

        try {
            // Draw non-best boxes first so the winning box stays on top.
            val ordered = dets.sortedBy { it === best }
            for (d in ordered) {
                val x1 = (d.box[0] * s).toInt()
                val y1 = (d.box[1] * s).toInt()
                val x2 = (d.box[2] * s).toInt()
                val y2 = (d.box[3] * s).toInt()
                val color = VisionConstants.COLORS[d.cls] ?: VisionConstants.DEFAULT_COLOR
                val thickness = if (d === best) 3 else 1
                Imgproc.rectangle(vis, Point(x1.toDouble(), y1.toDouble()), Point(x2.toDouble(), y2.toDouble()), color, thickness)
                val pct = (d.conf * 100.0).roundToInt()
                drawTag(vis, "${d.cls} $pct%", x1, y1, color)
            }

            return Imgcodecs.imwrite(annotatedFile.absolutePath, vis, params)
        } finally {
            params.release()
            vis.release()
        }
    }

    private fun drawTag(img: Mat, text: String, x: Int, y: Int, color: Scalar) {
        val baseLine = IntArray(1)
        val size = Imgproc.getTextSize(text, Imgproc.FONT_HERSHEY_SIMPLEX, 0.7, 2, baseLine)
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
            img,
            text,
            Point((x + 4).toDouble(), ty.toDouble()),
            Imgproc.FONT_HERSHEY_SIMPLEX,
            0.7,
            Scalar(255.0, 255.0, 255.0),
            2,
            Imgproc.LINE_AA,
        )
    }
}
