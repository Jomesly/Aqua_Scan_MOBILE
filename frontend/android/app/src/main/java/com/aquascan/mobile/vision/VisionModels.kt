package com.aquascan.mobile.vision

import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import org.json.JSONObject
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

    // Default matching backend/tilapiers/rules/thresholds.py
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

internal data class Detection(
    val cls: String,
    val conf: Double,
    val box: DoubleArray, // [x1, y1, x2, y2] in photo coordinates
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
    val detections: List<Detection> = emptyList(),
    val top: TopDetection? = null,
    val annotated: Boolean = false,
) {
    fun toJSObject(): JSObject = JSObject().apply {
        put("ok", ok)
        put("reasons", JSArray(reasons))
        put("quality", quality?.toJSObject() ?: JSONObject.NULL)
        // No sampling board: board, outline, length and area are always null (same JSON shape as pipeline.py).
        put("board", JSONObject.NULL)
        put("outline", JSONObject.NULL)
        val detsArr = JSArray()
        for (d in detections) detsArr.put(d.toJSObject())
        put("detections", detsArr)
        put("top", top?.toJSObject() ?: JSONObject.NULL)
        put("length_cm", JSONObject.NULL)
        put("area_cm2", JSONObject.NULL)
        put("annotated", annotated)
    }
}
