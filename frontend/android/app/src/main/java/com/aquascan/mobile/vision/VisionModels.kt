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

    // Batch photo mode: YOLO11s-seg fish segmentation (scripts/export_seg_onnx.py is the reference decoder).
    const val SEG_MODEL_NAME = "yolo11s_batch_seg"
    const val SEG_MODEL_ASSET_PATH = "models/yolo11s_batch_seg.onnx"
    const val DEFAULT_SEG_CONF = 0.45
    const val SEG_NMS_IOU = 0.55
    const val SEG_PRE_NMS_MAX = 300
    const val SEG_NUM_COEFFS = 32
    const val SEG_PAD_VALUE = 114.0
    const val MAX_BATCH_FISH = 50
    const val CROP_PAD = 0.06

    // Batch mode identifies and counts tilapia only; lesion screening stays in single-fish mode.
    const val BATCH_CLASS = "Tilapia"
    const val STATUS_COUNTED = "Counted"
    val OUTLINE_COLOR = Scalar(208.0, 224.0, 64.0) // BGR aqua (#40E0D0), matches pipeline.py
    val OUTLINE_SHADOW = Scalar(40.0, 40.0, 40.0)
    val TAG_COLOR = Scalar(128.0, 128.0, 0.0) // BGR deep teal (#008080) behind white numbers
    const val TAG_FONT_SCALE = 0.8

    // Auto single-vs-batch decision constants (mirrored in pipeline.py and batchPostProcess.js).
    const val MODE_SINGLE = "single"
    const val MODE_BATCH = "batch"
    const val AUTO_HEALTHY_CONF = 0.45
    const val AUTO_DEFECT_CONF = 0.45
    const val AUTO_DEFECT_MAX_CONF = 0.55
    const val AUTO_HEALTHY_AREA_RATIO = 0.30
    const val AUTO_MAX_SEG_OVERRIDE = 4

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

/** One fish found by the batch segmenter. [cropMask] is CV_8U 0/255 at [cropRect] size and owned by [SegOutput]. */
internal class SegFish(
    val box: DoubleArray, // [x1, y1, x2, y2] in photo coordinates
    val segConf: Double,
    val cropRect: org.opencv.core.Rect,
    val cropMask: org.opencv.core.Mat,
)

/** Segmenter output; [close] releases every crop mask. [foundBeforeCap] counts boxes after NMS, before the 50 cap. */
internal class SegOutput(val fish: List<SegFish>, val foundBeforeCap: Int) : java.io.Closeable {
    override fun close() {
        for (f in fish) f.cropMask.release()
    }
}

internal data class BatchFish(
    val index: Int,
    val box: DoubleArray,
    val segConf: Double,
    val cls: String?,
    val conf: Double?,
    val status: String,
) {
    fun toJSObject(): JSObject = JSObject().apply {
        put("index", index)
        put("box", JSArray(box.toList()))
        put("seg_conf", segConf)
        put("cls", cls ?: JSONObject.NULL)
        put("conf", conf ?: JSONObject.NULL)
        put("status", status)
    }
}

internal data class BatchResult(
    val ok: Boolean,
    val reasons: List<String>,
    val quality: QualityResult? = null,
    val fish: List<BatchFish> = emptyList(),
    val annotated: Boolean = false,
) {
    fun toJSObject(): JSObject = JSObject().apply {
        put("ok", ok)
        put("fish_count", fish.size)
        val arr = JSArray()
        for (f in fish) arr.put(f.toJSObject())
        put("fish", arr)
        put("annotated", annotated)
        put("reasons", JSArray(reasons))
        put("quality", quality?.toJSObject() ?: JSONObject.NULL)
    }
}

internal data class AutoResult(
    val mode: String,
    val single: PipelineResult? = null,
    val batch: BatchResult? = null,
) {
    fun toJSObject(): JSObject = JSObject().apply {
        put("mode", mode)
        if (single != null) put("single", single.toJSObject())
        if (batch != null) put("batch", batch.toJSObject())
    }
}
