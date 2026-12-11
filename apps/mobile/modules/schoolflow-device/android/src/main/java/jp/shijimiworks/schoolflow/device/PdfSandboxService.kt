package jp.shijimiworks.schoolflow.device

import android.app.Service
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.*
import java.io.FileOutputStream
import kotlin.math.*

/** Isolated UID: receives only opened file descriptors, no app data/storage/network access. */
class PdfSandboxService : Service() {
  private val parserThread = HandlerThread("schoolflow-pdf").apply { start() }
  override fun onBind(intent: Intent?): IBinder = Messenger(Handler(parserThread.looper) { message ->
    val watchdog = Handler(Looper.getMainLooper())
    val terminate = Runnable { Process.killProcess(Process.myPid()) }
    watchdog.postDelayed(terminate, 20_000)
    val reply = Bundle()
    try {
      @Suppress("DEPRECATION") val input = message.data.getParcelable<ParcelFileDescriptor>("input") ?: throw DeviceFailure("INVALID_PDF")
      @Suppress("DEPRECATION") val output = message.data.getParcelable<ParcelFileDescriptor>("output")
      input.use { source ->
        checkDevice(source.statSize in 1..(20L*1024*1024), "FILE_TOO_LARGE")
        PdfRenderer(source).use { renderer ->
          checkDevice(renderer.pageCount in 1..50, "PAGE_LIMIT")
          reply.putInt("pageCount", renderer.pageCount)
          val pageNumber = message.arg1
          if (pageNumber > 0) {
            checkDevice(pageNumber <= renderer.pageCount && output != null, "INVALID_PAGE")
            renderer.openPage(pageNumber-1).use { page ->
              checkDevice(page.width in 1..20000 && page.height in 1..20000, "INVALID_PDF")
              checkDevice(max(page.width,page.height).toDouble()/min(page.width,page.height) <= 30, "INVALID_PDF")
              val scale = min(2.5,min(2600.0/max(page.width,page.height),sqrt(4_000_000.0/(page.width.toDouble()*page.height))))
              val width = max(1,(page.width*scale).toInt()); val height=max(1,(page.height*scale).toInt())
              val bitmap = Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888)
              try {
                bitmap.eraseColor(Color.WHITE)
                page.render(bitmap,null,null,PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                FileOutputStream(output!!.fileDescriptor).use { stream -> checkDevice(bitmap.compress(Bitmap.CompressFormat.PNG,100,stream),"INVALID_PDF");stream.fd.sync() }
                reply.putInt("width",width); reply.putInt("height",height)
              } finally { bitmap.recycle() }
            }
          }
        }
      }
      output?.close()
    } catch (error: Throwable) {
      reply.putString("error",if(error is DeviceFailure)error.safeCode else "INVALID_PDF")
    } finally {
      watchdog.removeCallbacks(terminate)
      runCatching { message.replyTo?.send(Message.obtain().apply { data=reply }) }
      // Each request uses a fresh parser process; no retained parsed document/cache.
      Process.killProcess(Process.myPid())
    }
    true
  }).binder
  override fun onDestroy() { parserThread.quitSafely(); super.onDestroy() }
}
