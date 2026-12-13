package boo.igor.phone

import android.annotation.SuppressLint
import android.content.Context
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.lifecycle.LifecycleOwner
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.Executors
import zxingcpp.BarcodeReader

class ScannerModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("Scanner")
    View(ScannerView::class) { Events("onScan") }
  }
}

/** What the camera sees, until there's a QR code in it. ZXing reads it, on the phone and without Google's services. */
@SuppressLint("ViewConstructor")
class ScannerView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override val shouldUseAndroidLayout = true
  private val onScan by EventDispatcher<Map<String, String>>()
  private val reader = BarcodeReader(BarcodeReader.Options(formats = setOf(BarcodeReader.Format.QR_CODE), tryHarder = true, tryRotate = true, tryInvert = true, tryDownscale = true))
  private val thread = Executors.newSingleThreadExecutor()
  private val camera = LifecycleCameraController(context).apply {
    setEnabledUseCases(CameraController.IMAGE_ANALYSIS)
    imageAnalysisResolutionSelector = ResolutionSelector.Builder().setResolutionStrategy(ResolutionStrategy(android.util.Size(1280, 720), ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER)).build()
  }

  init {
    val preview = PreviewView(context)
    // over other views, and it fades with them
    preview.implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    preview.controller = camera
    addView(preview, LayoutParams(MATCH_PARENT, MATCH_PARENT))
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    camera.setImageAnalysisAnalyzer(thread) { image ->
      val text = image.use { reader.read(it) }.firstNotNullOfOrNull { it.text } ?: return@setImageAnalysisAnalyzer
      post {
        camera.clearImageAnalysisAnalyzer()
        onScan(mapOf("text" to text))
      }
    }
    camera.bindToLifecycle(appContext.currentActivity as LifecycleOwner)
  }

  override fun onDetachedFromWindow() {
    camera.clearImageAnalysisAnalyzer()
    camera.unbind()
    super.onDetachedFromWindow()
  }
}
