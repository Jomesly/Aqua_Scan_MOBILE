package com.aquascan.mobile.vision

import androidx.exifinterface.media.ExifInterface
import org.opencv.core.Core
import org.opencv.core.CvType
import org.opencv.core.Mat
import org.opencv.core.MatOfDouble
import org.opencv.core.MatOfInt
import org.opencv.core.MatOfPoint
import org.opencv.core.MatOfPoint2f
import org.opencv.core.Point
import org.opencv.core.Rect
import org.opencv.core.Scalar
import org.opencv.core.Size
import org.opencv.imgcodecs.Imgcodecs
import org.opencv.imgproc.Imgproc
import org.opencv.objdetect.ArucoDetector
import org.opencv.objdetect.DetectorParameters
import org.opencv.objdetect.Objdetect
import java.io.File
import java.io.IOException
import java.util.Locale
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Full on-device OpenCV + YOLOv8s screening pipeline mirroring:
 *   backend/tilapiers/vision/{quality,board,outline,screening,pipeline}.py
 *
 * Every intermediate OpenCV Mat is released deterministically in try/finally blocks.
 */
internal object VisionPipeline {

    private data class BoardDetection(
        val info: BoardInfo,
        val warped: Mat?,
        val cmPerPx: Double?,
        val reasons: List<String>,
    )

    fun processPhoto(
        photoFile: File,
        annotatedFile: File,
        boardMode: Boolean,
        boardWidthCm: Double,
        boardHeightCm: Double,
        detConf: Double,
        screener: OnnxScreener,
    ): PipelineResult {
        val img = loadBgrWithExif(photoFile)
        var warped: Mat? = null
        var cropSubmat: Mat? = null
        try {
            val q = assessQuality(img)
            val reasons = ArrayList<String>()
            if (!q.ok) {
                if (boardMode) {
                    return PipelineResult(ok = false, reasons = q.reasons, quality = q)
                }
                for (r in q.reasons) reasons.add("Quality note: $r")
            }

            var work: Mat = img
            var cmPerPx: Double? = null
            var meas: OutlineMeasurement? = null
            var cropOffX = 0
            var cropOffY = 0
            var boardInfo: BoardInfo? = null

            if (boardMode) {
                val b = detectBoard(img, boardWidthCm, boardHeightCm)
                boardInfo = b.info
                warped = b.warped
                if (!b.info.ok || warped == null || b.cmPerPx == null) {
                    return PipelineResult(ok = false, reasons = b.reasons, quality = q, board = boardInfo)
                }
                work = warped
                cmPerPx = b.cmPerPx

                meas = measureOutline(work, cmPerPx)
                if (!meas.ok) {
                    return PipelineResult(
                        ok = false,
                        reasons = meas.reasons,
                        quality = q,
                        board = boardInfo,
                        outline = meas.toFailureJSObject(),
                    )
                }
            }

            val crop: Mat = if (meas?.bbox != null) {
                val bbox = meas.bbox
                val bw = bbox[2] - bbox[0]
                val bh = bbox[3] - bbox[1]
                val pad = (0.06 * max(bw, bh)).toInt()
                val h = work.rows()
                val w = work.cols()
                val x1 = max(0, bbox[0] - pad)
                val y1 = max(0, bbox[1] - pad)
                val x2 = min(w, bbox[2] + pad)
                val y2 = min(h, bbox[3] + pad)
                if (x2 > x1 && y2 > y1) {
                    cropOffX = x1
                    cropOffY = y1
                    cropSubmat = work.submat(Rect(x1, y1, x2 - x1, y2 - y1))
                    cropSubmat
                } else {
                    work
                }
            } else {
                work
            }

            val dets: List<Detection> = if (!screener.isAvailable()) {
                reasons.add("Screening model unavailable: fish not screened.")
                emptyList()
            } else {
                val predicted = screener.predict(crop, detConf)
                if (predicted.isEmpty()) {
                    val pct = (detConf * 100.0).roundToInt()
                    reasons.add("No fish class above the detection threshold ($pct%): fish not screened.")
                }
                predicted
            }

            // Defect wins over Healthy (paper Step 10).
            val disease = dets.filter { it.cls != VisionConstants.HEALTHY }
            val best = (disease.ifEmpty { dets }).maxByOrNull { it.conf }
            val top = best?.let { TopDetection(cls = it.cls, conf = it.conf) }

            val annotated = annotateAndSave(work, meas, dets, best, cropOffX, cropOffY, annotatedFile)

            return PipelineResult(
                ok = true,
                reasons = reasons,
                quality = q,
                board = boardInfo,
                outline = meas?.toSuccessJSObject(),
                detections = dets,
                top = top,
                lengthCm = meas?.lengthCm,
                areaCm2 = meas?.areaCm2,
                annotated = annotated,
            )
        } finally {
            cropSubmat?.release()
            warped?.release()
            img.release()
        }
    }

    private fun loadBgrWithExif(file: File): Mat {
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

    private fun assessQuality(imgBgr: Mat): QualityResult {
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
                reasons.add("Photo is too bright: shade the board from direct sun.")
            }
            if (glare > VisionConstants.GLARE_MAX_SHARE) {
                reasons.add("Strong glare on the board: tilt or shade it to remove reflections.")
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

    private fun detectBoard(imgBgr: Mat, widthCm: Double, heightCm: Double): BoardDetection {
        val gray = Mat()
        val ids = Mat()
        val corners = ArrayList<Mat>()
        var srcMat: MatOfPoint2f? = null
        var dstMat: MatOfPoint2f? = null
        var homography: Mat? = null

        try {
            Imgproc.cvtColor(imgBgr, gray, Imgproc.COLOR_BGR2GRAY)
            val dict = Objdetect.getPredefinedDictionary(Objdetect.DICT_4X4_50)
            val detector = ArucoDetector(dict, DetectorParameters())
            detector.detectMarkers(gray, corners, ids)

            val found = HashMap<Int, Point>()
            if (!ids.empty()) {
                val idCount = ids.rows()
                val idBuf = IntArray(idCount)
                ids.get(0, 0, idBuf)
                val cornerCount = min(idCount, corners.size)
                for (idx in 0 until cornerCount) {
                    val markerId = idBuf[idx]
                    val innerCornerIdx = VisionConstants.INNER_CORNER[markerId] ?: continue
                    if (markerId in found) continue
                    val cMat = corners[idx]
                    val pts = FloatArray(8)
                    cMat.get(0, 0, pts)
                    val cx = pts[innerCornerIdx * 2].toDouble()
                    val cy = pts[innerCornerIdx * 2 + 1].toDouble()
                    found[markerId] = Point(cx, cy)
                }
            }

            val missing = (0..3).filter { it !in found }.mapNotNull { VisionConstants.MARKER_NAMES[it] }
            if (missing.isNotEmpty()) {
                return BoardDetection(
                    info = BoardInfo(found = found.keys.sorted(), ok = false),
                    warped = null,
                    cmPerPx = null,
                    reasons = listOf(
                        "Board marker missing: ${missing.joinToString(", ")}. Keep all four corner markers " +
                            "uncovered and inside the frame.",
                    ),
                )
            }

            val w = max(1, (widthCm * VisionConstants.PX_PER_CM).roundToInt())
            val h = max(1, (heightCm * VisionConstants.PX_PER_CM).roundToInt())
            srcMat = MatOfPoint2f(found[0]!!, found[1]!!, found[2]!!, found[3]!!)
            dstMat = MatOfPoint2f(
                Point(0.0, 0.0),
                Point(w.toDouble(), 0.0),
                Point(w.toDouble(), h.toDouble()),
                Point(0.0, h.toDouble()),
            )
            homography = Imgproc.getPerspectiveTransform(srcMat, dstMat)
            val warped = Mat()
            Imgproc.warpPerspective(imgBgr, warped, homography, Size(w.toDouble(), h.toDouble()))

            return BoardDetection(
                info = BoardInfo(found = listOf(0, 1, 2, 3), ok = true),
                warped = warped,
                cmPerPx = 1.0 / VisionConstants.PX_PER_CM,
                reasons = emptyList(),
            )
        } finally {
            homography?.release()
            dstMat?.release()
            srcMat?.release()
            for (c in corners) c.release()
            ids.release()
            gray.release()
        }
    }

    private fun measureOutline(workBgr: Mat, cmPerPx: Double): OutlineMeasurement {
        val h = workBgr.rows()
        val w = workBgr.cols()
        val labU8 = Mat()
        val dist = Mat(h, w, CvType.CV_32FC1)
        val blurred = Mat()
        val d8 = Mat(h, w, CvType.CV_8UC1)
        val mask = Mat()
        val closed = Mat()
        val opened = Mat()
        val kernel = Imgproc.getStructuringElement(Imgproc.MORPH_ELLIPSE, Size(7.0, 7.0))
        val hierarchy = Mat()
        val contours = ArrayList<MatOfPoint>()
        val hullIdx = MatOfInt()
        val contour2f = MatOfPoint2f()
        val poly2f = MatOfPoint2f()

        try {
            Imgproc.cvtColor(workBgr, labU8, Imgproc.COLOR_BGR2Lab)
            val totalPx = h * w
            val labBytes = ByteArray(totalPx * 3)
            labU8.get(0, 0, labBytes)

            val (bgL, bgA, bgB) = borderMedianLab(labBytes, w, h)

            val distArr = FloatArray(totalPx)
            var p = 0
            for (i in 0 until totalPx) {
                val dl = (labBytes[p].toInt() and 0xFF) - bgL
                val da = (labBytes[p + 1].toInt() and 0xFF) - bgA
                val db = (labBytes[p + 2].toInt() and 0xFF) - bgB
                distArr[i] = sqrt(dl * dl + da * da + db * db).toFloat()
                p += 3
            }
            dist.put(0, 0, distArr)

            Imgproc.GaussianBlur(dist, blurred, Size(5.0, 5.0), 0.0)
            val maxDist = max(Core.minMaxLoc(blurred).maxVal, 1e-6)
            val blurredArr = FloatArray(totalPx)
            blurred.get(0, 0, blurredArr)
            val d8Arr = ByteArray(totalPx)
            val scale = 255.0 / maxDist
            for (i in 0 until totalPx) {
                val v = (blurredArr[i] * scale).toInt().coerceIn(0, 255)
                d8Arr[i] = v.toByte()
            }
            d8.put(0, 0, d8Arr)

            Imgproc.threshold(d8, mask, 0.0, 255.0, Imgproc.THRESH_BINARY or Imgproc.THRESH_OTSU)
            Imgproc.morphologyEx(mask, closed, Imgproc.MORPH_CLOSE, kernel, Point(-1.0, -1.0), 2)
            Imgproc.morphologyEx(closed, opened, Imgproc.MORPH_OPEN, kernel, Point(-1.0, -1.0), 1)

            Imgproc.findContours(opened, contours, hierarchy, Imgproc.RETR_EXTERNAL, Imgproc.CHAIN_APPROX_NONE)
            if (contours.isEmpty()) {
                return OutlineMeasurement(ok = false, reasons = listOf("No fish outline found on the board."))
            }

            var bestContour = contours[0]
            var bestArea = Imgproc.contourArea(bestContour)
            for (i in 1 until contours.size) {
                val area = Imgproc.contourArea(contours[i])
                if (area > bestArea) {
                    bestArea = area
                    bestContour = contours[i]
                }
            }

            if (bestArea < 0.002 * h.toDouble() * w.toDouble()) {
                return OutlineMeasurement(
                    ok = false,
                    reasons = listOf("Fish outline too small: is the fish on the board?"),
                )
            }

            Imgproc.convexHull(bestContour, hullIdx)
            val contourPts = bestContour.toArray()
            val indices = hullIdx.toArray()
            val hullPts = Array(indices.size) { k -> contourPts[indices[k]] }

            var maxPairDist = -1.0
            var ptA = hullPts[0]
            var ptB = hullPts[0]
            for (i in hullPts.indices) {
                for (j in i + 1 until hullPts.size) {
                    val d = hypot(hullPts[i].x - hullPts[j].x, hullPts[i].y - hullPts[j].y)
                    if (d > maxPairDist) {
                        maxPairDist = d
                        ptA = hullPts[i]
                        ptB = hullPts[j]
                    }
                }
            }
            if (maxPairDist < 0.0) maxPairDist = 0.0

            val rect = Imgproc.boundingRect(bestContour)
            val m = VisionConstants.EDGE_MARGIN_PX
            val touches = rect.x <= m || rect.y <= m || rect.x + rect.width >= w - m || rect.y + rect.height >= h - m

            contour2f.fromArray(*contourPts)
            Imgproc.approxPolyDP(contour2f, poly2f, 1.5, true)
            val polyPts = poly2f.toArray().toList()

            val reasons = if (touches) {
                listOf("Fish touches the board edge: the whole fish, including the tail fin, must be inside the markers.")
            } else {
                emptyList()
            }

            return OutlineMeasurement(
                ok = !touches,
                method = "classical",
                lengthCm = VisionConstants.roundTo(maxPairDist * cmPerPx, 2),
                areaCm2 = VisionConstants.roundTo(bestArea * cmPerPx * cmPerPx, 2),
                bbox = intArrayOf(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height),
                lengthLine = Pair(ptA, ptB),
                maskPoly = polyPts,
                touchesEdge = touches,
                reasons = reasons,
            )
        } finally {
            poly2f.release()
            contour2f.release()
            hullIdx.release()
            for (c in contours) c.release()
            hierarchy.release()
            kernel.release()
            opened.release()
            closed.release()
            mask.release()
            d8.release()
            blurred.release()
            dist.release()
            labU8.release()
        }
    }

    /**
     * Exact per-channel median over top-6, bottom-6, left-6, right-6 border strips (with the
     * same corner overlap weighting as `np.concatenate([lab[:6], lab[-6:], lab[:, :6], lab[:, -6:]])`).
     */
    private fun borderMedianLab(labBytes: ByteArray, w: Int, h: Int): Triple<Double, Double, Double> {
        val histL = IntArray(256)
        val histA = IntArray(256)
        val histB = IntArray(256)
        var count = 0

        fun addPixel(x: Int, y: Int) {
            val base = (y * w + x) * 3
            histL[labBytes[base].toInt() and 0xFF]++
            histA[labBytes[base + 1].toInt() and 0xFF]++
            histB[labBytes[base + 2].toInt() and 0xFF]++
            count++
        }

        val stripH = min(6, h)
        val stripW = min(6, w)
        for (y in 0 until stripH) for (x in 0 until w) addPixel(x, y)
        for (y in (h - stripH) until h) for (x in 0 until w) addPixel(x, y)
        for (y in 0 until h) for (x in 0 until stripW) addPixel(x, y)
        for (y in 0 until h) for (x in (w - stripW) until w) addPixel(x, y)

        return Triple(
            medianFromHist(histL, count),
            medianFromHist(histA, count),
            medianFromHist(histB, count),
        )
    }

    private fun medianFromHist(hist: IntArray, total: Int): Double {
        if (total <= 0) return 0.0
        val loTarget = (total - 1) / 2
        val hiTarget = total / 2
        var cum = 0
        var loVal = 0
        var hiVal = 0
        var foundLo = false
        for (v in 0..255) {
            cum += hist[v]
            if (!foundLo && cum > loTarget) {
                loVal = v
                foundLo = true
            }
            if (cum > hiTarget) {
                hiVal = v
                break
            }
        }
        return (loVal + hiVal) / 2.0
    }

    private fun annotateAndSave(
        work: Mat,
        meas: OutlineMeasurement?,
        dets: List<Detection>,
        best: Detection?,
        cropOffX: Int,
        cropOffY: Int,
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
        var polyMat: MatOfPoint? = null

        try {
            if (meas != null) {
                if (meas.maskPoly.isNotEmpty()) {
                    val scaledPts = Array(meas.maskPoly.size) { idx ->
                        val pt = meas.maskPoly[idx]
                        Point((pt.x * s).toInt().toDouble(), (pt.y * s).toInt().toDouble())
                    }
                    polyMat = MatOfPoint(*scaledPts)
                    Imgproc.polylines(vis, listOf(polyMat), true, Scalar(255.0, 220.0, 0.0), 2)
                }
                val line = meas.lengthLine
                if (line != null && meas.lengthCm != null) {
                    val p = Point((line.first.x * s).toInt().toDouble(), (line.first.y * s).toInt().toDouble())
                    val q2 = Point((line.second.x * s).toInt().toDouble(), (line.second.y * s).toInt().toDouble())
                    Imgproc.line(vis, p, q2, Scalar(0.0, 220.0, 255.0), 2)
                    val label = String.format(Locale.US, "L %.1f cm", meas.lengthCm)
                    drawTag(vis, label, p.x.toInt(), p.y.toInt(), Scalar(0.0, 150.0, 190.0))
                }
            }

            // Draw non-best boxes first so the winning box stays on top.
            val ordered = dets.sortedBy { it === best }
            for (d in ordered) {
                val x1 = ((d.box[0] + cropOffX) * s).toInt()
                val y1 = ((d.box[1] + cropOffY) * s).toInt()
                val x2 = ((d.box[2] + cropOffX) * s).toInt()
                val y2 = ((d.box[3] + cropOffY) * s).toInt()
                val color = VisionConstants.COLORS[d.cls] ?: VisionConstants.DEFAULT_COLOR
                val thickness = if (d === best) 3 else 1
                Imgproc.rectangle(vis, Point(x1.toDouble(), y1.toDouble()), Point(x2.toDouble(), y2.toDouble()), color, thickness)
                val pct = (d.conf * 100.0).roundToInt()
                drawTag(vis, "${d.cls} $pct%", x1, y1, color)
            }

            return Imgcodecs.imwrite(annotatedFile.absolutePath, vis, params)
        } finally {
            polyMat?.release()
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
