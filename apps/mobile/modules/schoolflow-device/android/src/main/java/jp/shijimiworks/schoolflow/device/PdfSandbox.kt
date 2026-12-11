package jp.shijimiworks.schoolflow.device

import android.content.*
import android.os.*
import java.io.File
import java.util.concurrent.CompletableFuture
import java.util.concurrent.TimeUnit

internal object PdfSandbox {
  fun process(context: Context, input: File, page: Int, output: File?): Bundle {
    val result = CompletableFuture<Bundle>()
    val receiver = Messenger(Handler(Looper.getMainLooper()) { message -> result.complete(message.data);true })
    val connection = object : ServiceConnection {
      override fun onServiceConnected(name: ComponentName?, binder: IBinder?) {
        try {
          val inputFd=ParcelFileDescriptor.open(input,ParcelFileDescriptor.MODE_READ_ONLY)
          val outputFd=output?.let { ParcelFileDescriptor.open(it,ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_TRUNCATE or ParcelFileDescriptor.MODE_READ_WRITE) }
          try {
            Messenger(binder).send(Message.obtain().apply { arg1=page;replyTo=receiver;data=Bundle().apply{putParcelable("input",inputFd);putParcelable("output",outputFd)} })
          } finally { inputFd.close();outputFd?.close() }
        } catch (_: Exception) { result.completeExceptionally(DeviceFailure("PDF_UNAVAILABLE")) }
      }
      override fun onServiceDisconnected(name: ComponentName?) { Handler(Looper.getMainLooper()).postDelayed({if(!result.isDone)result.completeExceptionally(DeviceFailure("INVALID_PDF"))},200) }
      override fun onNullBinding(name: ComponentName?) { result.completeExceptionally(DeviceFailure("PDF_UNAVAILABLE")) }
      override fun onBindingDied(name: ComponentName?) { result.completeExceptionally(DeviceFailure("PDF_UNAVAILABLE")) }
    }
    checkDevice(context.bindService(Intent(context,PdfSandboxService::class.java),connection,Context.BIND_AUTO_CREATE),"PDF_UNAVAILABLE")
    try {
      val reply = result.get(23,TimeUnit.SECONDS)
      reply.getString("error")?.let { throw DeviceFailure(it) }
      return reply
    } catch (error: DeviceFailure) { throw error }
    catch (_: Exception) { throw DeviceFailure("PDF_UNREADABLE") }
    finally { runCatching { context.unbindService(connection) } }
  }
}
