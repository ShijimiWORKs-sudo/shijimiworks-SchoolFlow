package jp.shijimiworks.schoolflow.device

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.util.Size
import android.view.Gravity
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import java.io.File
import java.util.UUID

/** CameraX writes exclusively to noBackup staging; never invokes an external camera/gallery. */
class PrivateCaptureActivity : ComponentActivity() {
  private var target: File? = null
  private var saved = false
  private var capture: ImageCapture? = null
  private lateinit var preview: PreviewView
  private lateinit var status: TextView
  private lateinit var captureButton: Button
  private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
    if(allowed)startCamera() else finishError("CAMERA_PERMISSION_DENIED")
  }
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    val directory=File(noBackupFilesDir,"schoolflow-parent-v1/staging").apply{mkdirs()}
    target=File(directory,"capture-${UUID.randomUUID()}.jpg")
    preview=PreviewView(this)
    status=TextView(this).apply{text="カメラを準備しています。写真はこのアプリ内だけに保存します。";setPadding(20,20,20,20);setBackgroundColor(0xffffffff.toInt());setTextColor(0xff222222.toInt())}
    val controls=LinearLayout(this).apply{orientation=LinearLayout.VERTICAL;addView(status)}
    captureButton=Button(this).apply{text="撮影する";isEnabled=false;setOnClickListener{takePhoto(this)}}
    controls.addView(captureButton)
    controls.addView(Button(this).apply{text="やめる";setOnClickListener{setResult(Activity.RESULT_CANCELED);finish()}})
    setContentView(FrameLayout(this).apply{addView(preview);addView(controls,FrameLayout.LayoutParams(-1,-2,Gravity.BOTTOM))})
    if(ContextCompat.checkSelfPermission(this,Manifest.permission.CAMERA)==PackageManager.PERMISSION_GRANTED)startCamera()
    else permission.launch(Manifest.permission.CAMERA)
  }
  private fun startCamera() {
    val future=ProcessCameraProvider.getInstance(this)
    future.addListener({
      try {
        val provider=future.get()
        @Suppress("DEPRECATION") val imageCapture=ImageCapture.Builder().setTargetResolution(Size(1600,2200)).setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY).build()
        val cameraPreview=Preview.Builder().build().also{it.setSurfaceProvider(preview.surfaceProvider)}
        provider.unbindAll();provider.bindToLifecycle(this,CameraSelector.DEFAULT_BACK_CAMERA,cameraPreview,imageCapture)
        capture=imageCapture
        status.text="撮影できます。プリント全体を写してください。写真はこのアプリ内だけに保存します。"
        captureButton.isEnabled=true
      }catch(_:Exception){finishError("CAMERA_UNAVAILABLE")}
    },ContextCompat.getMainExecutor(this))
  }
  private fun takePhoto(button:Button) {
    val imageCapture=capture?:return;val file=target?:return
    button.isEnabled=false
    imageCapture.takePicture(ImageCapture.OutputFileOptions.Builder(file).build(),ContextCompat.getMainExecutor(this),object:ImageCapture.OnImageSavedCallback{
      override fun onImageSaved(result:ImageCapture.OutputFileResults){saved=true;setResult(Activity.RESULT_OK,Intent().putExtra("captureName",file.name));finish()}
      override fun onError(error:ImageCaptureException){finishError("CAMERA_CAPTURE_FAILED")}
    })
  }
  private fun finishError(code:String){setResult(Activity.RESULT_CANCELED,Intent().putExtra("safeError",code));finish()}
  override fun onDestroy(){if(!saved)target?.delete();super.onDestroy()}
}
