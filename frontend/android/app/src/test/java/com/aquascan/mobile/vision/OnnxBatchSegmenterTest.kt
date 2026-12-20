package com.aquascan.mobile.vision

import org.junit.Assert.assertEquals
import org.junit.Test

class OnnxBatchSegmenterTest {
    @Test
    fun mergedWrapCountsSmallerBoxesAtInclusiveContainmentThreshold() {
        val wrap = doubleArrayOf(10.0, 10.0, 60.0, 50.0)
        val inside = doubleArrayOf(15.0, 15.0, 25.0, 25.0)
        val atThreshold = doubleArrayOf(52.0, 30.0, 62.0, 40.0)
        val belowThreshold = doubleArrayOf(53.0, 30.0, 63.0, 40.0)
        val sameArea = doubleArrayOf(12.0, 10.0, 62.0, 50.0)

        fun filter(vararg boxes: DoubleArray) =
            OnnxBatchSegmenter.filterGiantBlobs(boxes.toList(), 100, 100) {
                error("These boxes are too small to require a fill check")
            }

        assertEquals(listOf(1, 2), filter(wrap, inside, atThreshold))
        assertEquals(listOf(0, 1), filter(wrap, inside))
        assertEquals(listOf(0, 1, 2), filter(wrap, inside, belowThreshold))
        assertEquals(listOf(0, 1, 2), filter(wrap, inside, sameArea))
    }

    @Test
    fun hollowWrapUsesStrictAreaAndFillThresholds() {
        val oversized = doubleArrayOf(0.0, 0.0, 80.0, 50.0)
        val atAreaThreshold = doubleArrayOf(0.0, 0.0, 70.0, 50.0)
        val neighbor = doubleArrayOf(85.0, 60.0, 95.0, 70.0)

        fun filter(box: DoubleArray, foreground: Int) =
            OnnxBatchSegmenter.filterGiantBlobs(listOf(box, neighbor), 100, 100) { index ->
                assertEquals(0, index)
                foreground
            }

        assertEquals(listOf(1), filter(oversized, 1799))
        assertEquals(listOf(0, 1), filter(oversized, 1800))
        assertEquals(
            listOf(0, 1),
            OnnxBatchSegmenter.filterGiantBlobs(listOf(atAreaThreshold, neighbor), 100, 100) {
                error("A box at the area threshold requires no fill check")
            },
        )
    }

    @Test
    fun singleCloseUpBypassesHollowWrapCheck() {
        val closeUp = doubleArrayOf(0.0, 0.0, 80.0, 50.0)

        assertEquals(
            listOf(0),
            OnnxBatchSegmenter.filterGiantBlobs(listOf(closeUp), 100, 100) {
                error("A single post-NMS detection requires no fill check")
            },
        )
    }
}
