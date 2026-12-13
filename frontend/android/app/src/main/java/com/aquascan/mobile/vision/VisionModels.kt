package com.aquascan.mobile.vision

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import org.json.JSONObject
import org.opencv.core.Point
import org.opencv.core.Scalar
import kotlin.math.pow
import kotlin.math.round

internal object VisionConstants {
    // Exact visible-defect class strings matching backend/tilapiers/rules/health.py & Status.jsx.
    const val HEALTHY = "Healthy"
    const val EROSION = "Skin erosion"
    const val RED_SORES = "Red sores"

    // Index order in backend/models/yolov8s_best.pt: {0: 'Healthy', 1: 'Aeromonas', 2: 'TiLV'}
    val CLASS_LABELS = arrayOf(HEALTHY, RED_SORES, EROSION)

    const val MODEL_NAME = "yolov8s_best"
    const val MODEL_ASSET_PATH = "models/yolov8s_best.onnx"
    const val IMGSZ = 640
    const val NMS_IOU = 0.45f

    // Quality thresholds (backend/tilapiers/vision/quality.py)
    const val QUALITY_MAX_SIDE = 1024
    const val SHARPNESS_MIN = 60.0
    const val BRIGHTNESS_MIN = 50.0
    const val BRIGHTNESS_MAX = 215.0
    const val GLARE_MAX_SHARE = 0.08

    // Board & outline constants (board.py, board_sheet.py, outline.py)
    const val PX_PER_CM = 20.0
    const val EDGE_MARGIN_PX = 3
    val INNER_CORNER = mapOf(0 to 2, 1 to 3, 2 to 0, 3 to 1)
    val MARKER_NAMES = mapOf(
        0 to "top-left",
        1 to "top-right",
        2 to "bottom-right",
        3 to "bottom-left",
    )

    // Defaults & safe upper bounds matching backend/tilapiers/rules/thresholds.py
    const val DEFAULT_BOARD_WIDTH_CM = 32.0
    const val DEFAULT_BOARD_HEIGHT_CM = 20.0
    const val MAX_BOARD_CM = 100.0 // 2000 px at PX_PER_CM = 20; prevents native/heap OOM
    const val DEFAULT_DET_CONF = 0.25

    // BGR annotation colors matching backend/tilapiers/vision/pipeline.py
    val COLORS: Map<String, Scalar> = mapOf(
        HEALTHY to Scalar(80.0, 160.0, 40.0),
        RED_SORES to Scalar(30.0, 30.0, 200.0),
        EROSION to Scalar(20.0, 120.0, 230.0),
    )
    val DEFAULT_COLOR = Scalar(200.0, 200.0, 200.0)

    fun roundTo(value: Double, decimals: Int): Double {
        val factor = 10.0.pow(decimals)
        return round(value * factor) / factor
    }
}

internal data class ModelInfo(
    val name: String,
    val available: Boolean,
    val error: String?,
    val classes: List<String>,
) {
    fun toJSObject(): JSObject = JSObject().apply {
        put("name", name)
        put("available", available)
        put("error", error ?: JSONObject.NULL)
        put("classes", JSArray(classes))
    }
}

internal data class QualityResult(
    val ok: Boolean,
    val sharpness: Double,
    val brightness: Double,
    val glareShare: Double,
    val reasons: List<String>,
) {
    fun toJSObject(): JSObject = JSObject().apply {
        put("ok", ok)
        put("sharpness", sharpness)
        put("brightness", brightness)
        put("glare_share", glareShare)
        put("reasons", JSArray(reasons))
    }
}

internal data class BoardInfo(
    val found: List<Int>,
    val ok: Boolean,
) {
    fun toJSObject(): JSObject = JSObject().apply {
        put("found", JSArray(found))
        put("ok", ok)
    }
}

internal data class OutlineMeasurement(
    val ok: Boolean,
    val method: String = "classical",
    val lengthCm: Double? = null,
    val areaCm2: Double? = null,
    val bbox: IntArray? = null,
    val lengthLine: Pair<Point, Point>? = null,
    val maskPoly: List<Point> = emptyList(),
    val touchesEdge: Boolean? = null,
    val reasons: List<String> = emptyList(),
) {
    /** Full outline object returned when outline check fails (matches pipeline.py line 50). */
    fun toFailureJSObject(): JSObject = JSObject().apply {
        put("ok", ok)
        put("method", method)
        if (lengthCm != null) put("length_cm", lengthCm)
        if (areaCm2 != null) put("area_cm2", areaCm2)
        if (bbox != null) put("bbox", JSArray(bbox.toList()))
        if (lengthLine != null) {
            val line = JSArray()
            line.put(JSArray(listOf(lengthLine.first.x, lengthLine.first.y)))
            line.put(JSArray(listOf(lengthLine.second.x, lengthLine.second.y)))
            put("length_line", line)
        }
        if (maskPoly.isNotEmpty()) {
            val poly = JSArray()
            for (pt in maskPoly) {
                poly.put(JSArray(listOf(pt.x.toInt(), pt.y.toInt())))
            }
            put("mask_poly", poly)
        }
        if (touchesEdge != null) put("touches_edge", touchesEdge)
        put("reasons", JSArray(reasons))
    }

    /** Compact outline summary returned on success (matches pipeline.py line 94). */
    fun toSuccessJSObject(): JSObject = JSObject().apply {
        put("method", method)
        put("length_cm", lengthCm ?: JSONObject.NULL)
        put("area_cm2", areaCm2 ?: JSONObject.NULL)
        put("bbox", if (bbox != null) JSArray(bbox.toList()) else JSONObject.NULL)
    }
}

internal data class Detection(
    val cls: String,
    val conf: Double,
    val box: DoubleArray, // [x1, y1, x2, y2] in crop coordinates
) {
    fun toJSObject(): JSObject = JSObject().apply {
        put("cls", cls)
        put("conf", conf)
        put("box", JSArray(box.toList()))
    }
}

internal data class TopDetection(
    val cls: String,
    val conf: Double,
) {
    fun toJSObject(): JSObject = JSObject().apply {
        put("cls", cls)
        put("conf", conf)
    }
}

internal data class PipelineResult(
    val ok: Boolean,
    val reasons: List<String>,
    val quality: QualityResult? = null,
    val board: BoardInfo? = null,
    val outline: JSObject? = null,
    val detections: List<Detection> = emptyList(),
    val top: TopDetection? = null,
    val lengthCm: Double? = null,
    val areaCm2: Double? = null,
    val annotated: Boolean = false,
) {
    fun toJSObject(): JSObject = JSObject().apply {
        put("ok", ok)
        put("reasons", JSArray(reasons))
        put("quality", quality?.toJSObject() ?: JSONObject.NULL)
        put("board", board?.toJSObject() ?: JSONObject.NULL)
        put("outline", outline ?: JSONObject.NULL)
        val detsArr = JSArray()
        for (d in detections) detsArr.put(d.toJSObject())
        put("detections", detsArr)
        put("top", top?.toJSObject() ?: JSONObject.NULL)
        put("length_cm", lengthCm ?: JSONObject.NULL)
        put("area_cm2", areaCm2 ?: JSONObject.NULL)
        put("annotated", annotated)
    }
}
