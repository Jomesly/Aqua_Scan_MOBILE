package com.aquascan.mobile.vision

import org.junit.Assert.assertEquals
import org.junit.Test

/**
 * Boundary table for [AutoPipeline.decideAutoMode]. Every row is mirrored 1:1 in
 * `backend/tests/test_auto_capture.py::test_decide_auto_mode` and in
 * `frontend/src/lib/batchPostProcess.test.js`; keep the three in lock-step.
 *
 * All rows use a 1000 x 100 photo, so a 300 px wide, 100 px tall box covers exactly 30% of it.
 */
class AutoPipelineTest {

    private fun healthy(width: Double = 300.0, conf: Double = 0.45) =
        Detection(VisionConstants.HEALTHY, conf, doubleArrayOf(0.0, 0.0, width, 100.0))

    private fun defect(conf: Double) =
        Detection(VisionConstants.RED_SORES, conf, doubleArrayOf(0.0, 0.0, 50.0, 50.0))

    private fun segments(count: Int): List<DoubleArray> = List(count) { doubleArrayOf(0.0, 0.0, 24.0, 24.0) }

    private fun decide(segCount: Int, vararg dets: Detection, width: Int = 1000, height: Int = 100) =
        AutoPipeline.decideAutoMode(segments(segCount), dets.toList(), width, height)

    private fun check(expected: String, segCount: Int, vararg dets: Detection) =
        assertEquals("segCount=$segCount dets=${dets.toList()}", expected, decide(segCount, *dets))

    @Test
    fun constantsMatchTheSharedParityValues() {
        assertEquals(0.45, VisionConstants.AUTO_HEALTHY_CONF, 0.0)
        assertEquals(0.45, VisionConstants.AUTO_DEFECT_CONF, 0.0)
        assertEquals(0.55, VisionConstants.AUTO_DEFECT_MAX_CONF, 0.0)
        assertEquals(0.30, VisionConstants.AUTO_HEALTHY_AREA_RATIO, 0.0)
        assertEquals(4, VisionConstants.AUTO_MAX_SEG_OVERRIDE)
        assertEquals("single", VisionConstants.MODE_SINGLE)
        assertEquals("batch", VisionConstants.MODE_BATCH)
    }

    @Test
    fun zeroOrOneSegmentIsAlwaysSingle() {
        check("single", 0)
        check("single", 1, healthy(), healthy())
        check("single", 1, defect(0.9), defect(0.9))
    }

    @Test
    fun twoSegmentsWithoutScreenerEvidenceIsBatch() {
        check("batch", 2)
    }

    @Test
    fun healthyAreaRatioBoundaryIsThirtyPercentInclusive() {
        check("batch", 2, healthy(299.0))
        check("single", 2, healthy(300.0))
    }

    @Test
    fun healthyConfidenceBoundaryIsInclusiveAtPoint45() {
        check("batch", 2, healthy(conf = 0.449))
        check("single", 2, healthy(conf = 0.45))
    }

    @Test
    fun twoQualifyingHealthyBoxesNeverOverrideBatch() {
        check("batch", 2, healthy(), healthy())
    }

    @Test
    fun defectConfidenceBoundaryIsInclusiveAtPoint55() {
        check("batch", 2, defect(0.549))
        check("single", 2, defect(0.55))
    }

    @Test
    fun anyQualifyingHealthyBoxBlocksTheDefectOverride() {
        check("batch", 2, healthy(299.0), defect(0.549))
        check("batch", 2, healthy(299.0), defect(0.55))
        check("single", 2, healthy(300.0), defect(0.55))
    }

    @Test
    fun lowConfidenceHealthyBoxDoesNotBlockTheDefectOverride() {
        check("single", 2, healthy(299.0, 0.449), defect(0.55))
    }

    @Test
    fun lowConfidenceDefectsAreIgnoredButAStrongOneStillWins() {
        check("single", 2, defect(0.449), defect(0.55))
        check("batch", 2, defect(0.449), defect(0.5))
    }

    @Test
    fun overrideCapIsFourSegments() {
        check("single", 4, healthy())
        check("single", 4, defect(0.55))
        check("batch", 5, healthy())
        check("batch", 5, defect(0.55))
    }

    @Test
    fun healthyAreaRatioScalesWithImageSize() {
        // 300 x 100 px box on a 1000 x 100 image is 30%; on a 1000 x 101 image it falls just under.
        assertEquals("single", decide(2, healthy(300.0), width = 1000, height = 100))
        assertEquals("batch", decide(2, healthy(300.0), width = 1000, height = 101))
    }

    @Test
    fun zeroSizedImageClampsAreaAndMalformedBoxesCountAsZeroArea() {
        assertEquals("single", decide(2, healthy(), width = 0, height = 0))
        val shortBox = Detection(VisionConstants.HEALTHY, 0.9, doubleArrayOf(0.0, 0.0, 5.0))
        assertEquals("batch", AutoPipeline.decideAutoMode(segments(2), listOf(shortBox), 1000, 100))
        val inverted = Detection(VisionConstants.HEALTHY, 0.9, doubleArrayOf(400.0, 0.0, 0.0, 100.0))
        assertEquals("batch", AutoPipeline.decideAutoMode(segments(2), listOf(inverted), 1000, 100))
    }
}
