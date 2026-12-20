package com.aquascan.mobile.vision

import java.io.File
import kotlin.math.max

/**
 * Automatic Single-Fish vs. Batch-Photo detection and processing pipeline, mirroring
 * `decide_auto_mode()` and `process_auto_photo()` in `backend/tilapiers/vision/pipeline.py`.
 *
 * Decodes the photo once, runs both the segmenter and screener on the same OpenCV `Mat`,
 * picks the winning mode deterministically, and renders only that mode's annotated JPEG.
 * Every native `Mat` and `SegOutput` is released deterministically in `try/finally` / `.use`.
 */
internal object AutoPipeline {

    private fun boxAreaRatio(box: DoubleArray, imgArea: Double): Double {
        if (box.size < 4) return 0.0
        val w = max(0.0, box[2] - box[0])
        val h = max(0.0, box[3] - box[1])
        return (w * h) / imgArea
    }

    /**
     * Deterministic Single-Fish vs. Batch-Photo decision rule.
     *
     * Mirrors `decide_auto_mode()` in `backend/tilapiers/vision/pipeline.py` and
     * `decideAutoMode()` in `frontend/src/lib/batchPostProcess.js`.
     */
    fun decideAutoMode(
        segBoxes: List<DoubleArray>,
        scrDets: List<Detection>,
        imgWidth: Int,
        imgHeight: Int,
    ): String {
        val segCount = segBoxes.size
        if (segCount <= 1) {
            return VisionConstants.MODE_SINGLE
        }

        val imgArea = max(1.0, imgWidth.toDouble() * imgHeight.toDouble())
        val healthyDets = scrDets.filter {
            it.cls == VisionConstants.HEALTHY && it.conf >= VisionConstants.AUTO_HEALTHY_CONF
        }
        val defectDets = scrDets.filter {
            it.cls != VisionConstants.HEALTHY && it.conf >= VisionConstants.AUTO_DEFECT_CONF
        }

        // Close-up single healthy fish where segmenter splits fins/body into 2-4 boxes.
        if (healthyDets.size == 1 &&
            boxAreaRatio(healthyDets[0].box, imgArea) >= VisionConstants.AUTO_HEALTHY_AREA_RATIO &&
            segCount <= VisionConstants.AUTO_MAX_SEG_OVERRIDE
        ) {
            return VisionConstants.MODE_SINGLE
        }

        // Close-up single diseased fish held in hands where segmenter detects fingers/fins.
        if (defectDets.isNotEmpty() &&
            defectDets.maxOf { it.conf } >= VisionConstants.AUTO_DEFECT_MAX_CONF &&
            healthyDets.isEmpty() &&
            segCount <= VisionConstants.AUTO_MAX_SEG_OVERRIDE
        ) {
            return VisionConstants.MODE_SINGLE
        }

        return VisionConstants.MODE_BATCH
    }

    fun processAutoPhoto(
        photoFile: File,
        annotatedFile: File,
        detConf: Double,
        segConf: Double,
        screener: OnnxScreener,
        segmenter: OnnxBatchSegmenter,
    ): AutoResult {
        val img = VisionPipeline.loadBgrWithExif(photoFile)
        try {
            val q = VisionPipeline.assessQuality(img)
            val screenerAvailable = screener.isAvailable()

            if (!segmenter.isAvailable()) {
                val dets = if (screenerAvailable) screener.predict(img, detConf) else emptyList()
                val single = VisionPipeline.finishSinglePhoto(img, q, dets, screenerAvailable, detConf, annotatedFile)
                return AutoResult(mode = VisionConstants.MODE_SINGLE, single = single)
            }

            segmenter.segment(img, segConf).use { seg ->
                val dets = if (screenerAvailable) screener.predict(img, detConf) else emptyList()
                val mode = decideAutoMode(
                    segBoxes = seg.fish.map { it.box },
                    scrDets = dets,
                    imgWidth = img.cols(),
                    imgHeight = img.rows(),
                )
                return if (mode == VisionConstants.MODE_BATCH) {
                    val batch = BatchPipeline.finishBatchPhoto(img, q, seg, segConf, annotatedFile)
                    AutoResult(mode = VisionConstants.MODE_BATCH, batch = batch)
                } else {
                    val single = VisionPipeline.finishSinglePhoto(img, q, dets, screenerAvailable, detConf, annotatedFile)
                    AutoResult(mode = VisionConstants.MODE_SINGLE, single = single)
                }
            }
        } finally {
            img.release()
        }
    }
}
