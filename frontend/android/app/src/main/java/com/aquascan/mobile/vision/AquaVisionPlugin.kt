package com.aquascan.mobile.vision

import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.opencv.android.OpenCVLoader
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException

/**
 * Capacitor plugin exposing on-device OpenCV + ONNX Runtime YOLOv8s screening.
 *
 * Methods:
 *   - getModelInfo() -> { name, available, error, classes }
 *   - processPhoto({ photoPath, annotatedPath, detConf }) — direct screening; legacy board options are ignored
 *   - processBatchPhoto({ photoPath, annotatedPath, segConf }) — batch photo: identify and count tilapia (no screening)
 *   - processAutoPhoto({ photoPath, annotatedPath, detConf, segConf }) — automatic single-fish vs batch-photo detection
 */
@CapacitorPlugin(name = "AquaVision")
class AquaVisionPlugin : Plugin() {

    private val worker: ExecutorService = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "AquaVisionWorker").apply { isDaemon = true }
    }

    @Volatile
    private var opencvReady: Boolean = false

    @Volatile
    private var opencvError: String? = null

    @Volatile
    private var screener: OnnxScreener? = null

    @Volatile
    private var segmenter: OnnxBatchSegmenter? = null

    @Volatile
    private var destroyed: Boolean = false

    override fun load() {
        super.load()
        try {
            opencvReady = OpenCVLoader.initLocal()
            if (!opencvReady) {
                opencvError = "OpenCV native library failed to initialize."
            }
        } catch (exc: Throwable) {
            opencvReady = false
            opencvError = "OpenCV initialization failed: ${exc.message ?: exc.javaClass.simpleName}"
        }
        screener = OnnxScreener(context.applicationContext)
        // Cheap to construct: the batch model is only extracted and loaded on the first batch photo.
        segmenter = OnnxBatchSegmenter(context.applicationContext)
    }

    @PluginMethod
    fun getModelInfo(call: PluginCall) {
        if (destroyed) {
            call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
            return
        }
        try {
            worker.execute {
                try {
                    val activeScreener = screener
                    if (destroyed || activeScreener == null) {
                        call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
                        return@execute
                    }
                    val info = activeScreener.info()
                    if (!opencvReady) {
                        val combined = ModelInfo(
                            name = info.name,
                            available = false,
                            error = opencvError ?: info.error,
                            classes = info.classes,
                        )
                        call.resolve(combined.toJSObject())
                    } else {
                        call.resolve(info.toJSObject())
                    }
                } catch (exc: Throwable) {
                    call.reject("Failed to inspect vision model: ${exc.message ?: exc.javaClass.simpleName}")
                }
            }
        } catch (_: RejectedExecutionException) {
            call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
        }
    }

    @PluginMethod
    fun processPhoto(call: PluginCall) {
        if (destroyed) {
            call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
            return
        }
        if (!opencvReady) {
            call.reject(opencvError ?: "OpenCV native library is not available.")
            return
        }

        val rawPhotoPath = call.getString("photoPath")
        val rawAnnotatedPath = call.getString("annotatedPath")
        val detConf = call.getDouble("detConf") ?: VisionConstants.DEFAULT_DET_CONF

        if (!detConf.isFinite() || detConf <= 0.0 || detConf > 1.0) {
            call.reject("detConf must be a finite number in (0, 1].")
            return
        }

        try {
            worker.execute {
                try {
                    val activeScreener = screener
                    if (destroyed || activeScreener == null) {
                        call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
                        return@execute
                    }
                    val appContext = context.applicationContext
                    val photoFile = PathGuard.resolveReadablePhoto(appContext, rawPhotoPath)
                    val annotatedFile = PathGuard.resolveWritableOutput(appContext, rawAnnotatedPath, photoFile)

                    val result = VisionPipeline.processPhoto(
                        photoFile = photoFile,
                        annotatedFile = annotatedFile,
                        detConf = detConf,
                        screener = activeScreener,
                    )
                    call.resolve(result.toJSObject())
                } catch (exc: SecurityException) {
                    call.reject("Invalid file path: ${exc.message}", "E_INVALID_PATH")
                } catch (exc: IllegalArgumentException) {
                    call.reject(exc.message ?: "Invalid arguments.", "E_INVALID_ARGS")
                } catch (exc: Throwable) {
                    call.reject("Vision processing failed: ${exc.message ?: exc.javaClass.simpleName}", "E_VISION_FAILED")
                }
            }
        } catch (_: RejectedExecutionException) {
            call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
        }
    }

    /**
     * Batch photo mode: identify and count every tilapia, save one annotated photo. No lesion screening.
     * Options: { photoPath, annotatedPath, segConf (default 0.45) }. A detConf sent by older web bundles is ignored.
     */
    @PluginMethod
    fun processBatchPhoto(call: PluginCall) {
        if (destroyed) {
            call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
            return
        }
        if (!opencvReady) {
            call.reject(opencvError ?: "OpenCV native library is not available.")
            return
        }

        val rawPhotoPath = call.getString("photoPath")
        val rawAnnotatedPath = call.getString("annotatedPath")
        val segConf = call.getDouble("segConf") ?: VisionConstants.DEFAULT_SEG_CONF

        if (!segConf.isFinite() || segConf <= 0.0 || segConf > 1.0) {
            call.reject("segConf must be a finite number in (0, 1].")
            return
        }

        try {
            worker.execute {
                try {
                    val activeSegmenter = segmenter
                    if (destroyed || activeSegmenter == null) {
                        call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
                        return@execute
                    }
                    val appContext = context.applicationContext
                    val photoFile = PathGuard.resolveReadablePhoto(appContext, rawPhotoPath)
                    val annotatedFile = PathGuard.resolveWritableOutput(appContext, rawAnnotatedPath, photoFile)

                    val result = BatchPipeline.processBatchPhoto(
                        photoFile = photoFile,
                        annotatedFile = annotatedFile,
                        segConf = segConf,
                        segmenter = activeSegmenter,
                    )
                    call.resolve(result.toJSObject())
                } catch (exc: SecurityException) {
                    call.reject("Invalid file path: ${exc.message}", "E_INVALID_PATH")
                } catch (exc: IllegalArgumentException) {
                    call.reject(exc.message ?: "Invalid arguments.", "E_INVALID_ARGS")
                } catch (exc: OutOfMemoryError) {
                    call.reject("Not enough memory for this batch photo: retake it closer or with fewer fish.", "E_VISION_FAILED")
                } catch (exc: Throwable) {
                    call.reject("Batch processing failed: ${exc.message ?: exc.javaClass.simpleName}", "E_VISION_FAILED")
                }
            }
        } catch (_: RejectedExecutionException) {
            call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
        }
    }

    /**
     * Auto capture mode: decodes the photo once, runs both segmenter and screener, picks Single vs Batch,
     * and saves only the winning mode's annotated JPEG.
     * Options: { photoPath, annotatedPath, detConf (default 0.25), segConf (default 0.45) }.
     */
    @PluginMethod
    fun processAutoPhoto(call: PluginCall) {
        if (destroyed) {
            call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
            return
        }
        if (!opencvReady) {
            call.reject(opencvError ?: "OpenCV native library is not available.")
            return
        }

        val rawPhotoPath = call.getString("photoPath")
        val rawAnnotatedPath = call.getString("annotatedPath")
        val detConf = call.getDouble("detConf") ?: VisionConstants.DEFAULT_DET_CONF
        val segConf = call.getDouble("segConf") ?: VisionConstants.DEFAULT_SEG_CONF

        if (!detConf.isFinite() || detConf <= 0.0 || detConf > 1.0) {
            call.reject("detConf must be a finite number in (0, 1].")
            return
        }
        if (!segConf.isFinite() || segConf <= 0.0 || segConf > 1.0) {
            call.reject("segConf must be a finite number in (0, 1].")
            return
        }

        try {
            worker.execute {
                try {
                    val activeScreener = screener
                    val activeSegmenter = segmenter
                    if (destroyed || activeScreener == null || activeSegmenter == null) {
                        call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
                        return@execute
                    }
                    val appContext = context.applicationContext
                    val photoFile = PathGuard.resolveReadablePhoto(appContext, rawPhotoPath)
                    val annotatedFile = PathGuard.resolveWritableOutput(appContext, rawAnnotatedPath, photoFile)

                    val result = AutoPipeline.processAutoPhoto(
                        photoFile = photoFile,
                        annotatedFile = annotatedFile,
                        detConf = detConf,
                        segConf = segConf,
                        screener = activeScreener,
                        segmenter = activeSegmenter,
                    )
                    call.resolve(result.toJSObject())
                } catch (exc: SecurityException) {
                    call.reject("Invalid file path: ${exc.message}", "E_INVALID_PATH")
                } catch (exc: IllegalArgumentException) {
                    call.reject(exc.message ?: "Invalid arguments.", "E_INVALID_ARGS")
                } catch (exc: OutOfMemoryError) {
                    call.reject("Not enough memory for this photo: retake it closer or with fewer fish.", "E_VISION_FAILED")
                } catch (exc: Throwable) {
                    call.reject("Auto vision processing failed: ${exc.message ?: exc.javaClass.simpleName}", "E_VISION_FAILED")
                }
            }
        } catch (_: RejectedExecutionException) {
            call.reject("AquaVision plugin has been destroyed.", "E_DESTROYED")
        }
    }

    override fun handleOnDestroy() {
        destroyed = true
        super.handleOnDestroy()
        worker.shutdownNow()
        screener?.close()
        screener = null
        segmenter?.close()
        segmenter = null
    }
}
