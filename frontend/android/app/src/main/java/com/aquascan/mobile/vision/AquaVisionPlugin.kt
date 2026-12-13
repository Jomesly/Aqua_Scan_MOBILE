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
 *   - processPhoto({ photoPath, annotatedPath, boardMode, boardWidthCm, boardHeightCm, detConf })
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
        val boardMode = call.getBoolean("boardMode") ?: true
        val boardWidthCm = call.getDouble("boardWidthCm") ?: VisionConstants.DEFAULT_BOARD_WIDTH_CM
        val boardHeightCm = call.getDouble("boardHeightCm") ?: VisionConstants.DEFAULT_BOARD_HEIGHT_CM
        val detConf = call.getDouble("detConf") ?: VisionConstants.DEFAULT_DET_CONF

        if (!boardWidthCm.isFinite() || boardWidthCm <= 0.0 || boardWidthCm > VisionConstants.MAX_BOARD_CM) {
            call.reject("boardWidthCm must be a finite number in (0, ${VisionConstants.MAX_BOARD_CM}].")
            return
        }
        if (!boardHeightCm.isFinite() || boardHeightCm <= 0.0 || boardHeightCm > VisionConstants.MAX_BOARD_CM) {
            call.reject("boardHeightCm must be a finite number in (0, ${VisionConstants.MAX_BOARD_CM}].")
            return
        }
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
                        boardMode = boardMode,
                        boardWidthCm = boardWidthCm,
                        boardHeightCm = boardHeightCm,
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

    override fun handleOnDestroy() {
        destroyed = true
        super.handleOnDestroy()
        worker.shutdownNow()
        screener?.close()
        screener = null
    }
}
