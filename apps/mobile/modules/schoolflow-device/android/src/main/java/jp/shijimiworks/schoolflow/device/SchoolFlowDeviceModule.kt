package jp.shijimiworks.schoolflow.device

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.*
import android.net.Uri
import android.os.*
import android.provider.DocumentsContract
import android.system.Os
import android.system.OsConstants
import android.view.WindowManager
import androidx.exifinterface.media.ExifInterface
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.japanese.JapaneseTextRecognizerOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONObject
import java.io.*
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.*

class SchoolFlowDeviceModule : Module() {
  private val executor=Executors.newSingleThreadExecutor()
  private val epoch=AtomicLong(0)
  private val context:Context get()=appContext.reactContext?:throw DeviceFailure("DEVICE_UNAVAILABLE")
  private val vault by lazy{PrivateVault(context)}
  private val main=Handler(Looper.getMainLooper())
  @Volatile private var pending:Promise?=null
  @Volatile private var acquiring=false
  @Volatile private var sensitive=true
  @Volatile private var startupFailure=false
  @Volatile private var foreground=true
  private val ocrOutstanding=AtomicBoolean(false)
  private val samples=setOf("parent-notice.png","parent-notice.jpg","parent-notice.pdf","parent-dark.png","parent-tilted.png","parent-small.png")
  private val providers=setOf("com.android.externalstorage.documents","com.android.providers.downloads.documents","com.android.providers.media.documents")
  private val documentDirectory:File get()=File(vault.root,"documents").apply{mkdirs()}

  override fun definition()=ModuleDefinition {
    Name("SchoolFlowDevice")
    OnCreate { executor.execute{try{vault.cleanup();vault.recoverKeys()}catch(_:Exception){startupFailure=true}} }
    OnActivityEntersForeground { foreground=true;secureWindow() }
    OnActivityEntersBackground {
      foreground=false
      if(!acquiring)epoch.incrementAndGet()
      executor.execute{runCatching{vault.clearDirectory(vault.previews)}}
    }
    OnDestroy { epoch.incrementAndGet();pending?.reject("INTERRUPTED","操作が中断されました。",null);pending=null;executor.execute{runCatching{vault.cleanup()}};executor.shutdown() }
    AsyncFunction("capabilities") { promise:Promise -> work(promise){
      checkDevice(context.checkSelfPermission("android.permission.INTERNET")!=PackageManager.PERMISSION_GRANTED,"NETWORK_PERMISSION_FORBIDDEN")
      checkDevice(!startupFailure,"CLEANUP_FAILED")
      mapOf("platform" to "android","ocr" to "mlkit-bundled-japanese","localOnly" to true,"encrypted" to true,"maxBytes" to MAX_BYTES,"maxPages" to 50,"maxPixels" to 25_000_000,"camera" to context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY),"pdf" to true)
    } }
    AsyncFunction("getItem") { key:String,promise:Promise -> work(promise){vault.get("state.$key")?.let{bytes->try{String(bytes,Charsets.UTF_8)}finally{bytes.fill(0)}}} }
    AsyncFunction("setItem") { key:String,value:String,promise:Promise -> work(promise){val bytes=value.toByteArray(Charsets.UTF_8);try{checkDevice(bytes.size<=8*1024*1024,"STATE_TOO_LARGE");vault.put("state.$key",bytes);null}finally{bytes.fill(0)}} }
    AsyncFunction("removeItem") { key:String,promise:Promise -> work(promise){vault.remove("state.$key");null} }
    AsyncFunction("cleanup") { promise:Promise -> val preserveCapture=acquiring;if(!preserveCapture)epoch.incrementAndGet();work(promise){if(preserveCapture)vault.clearDirectory(vault.previews)else vault.cleanup();null} }
    AsyncFunction("reset") { promise:Promise -> epoch.incrementAndGet();work(promise){vault.reset();vault.clearDirectory(documentDirectory);null} }
    AsyncFunction("setSensitiveMode") { enabled:Boolean,promise:Promise -> main.post{sensitive=enabled;applyWindowProtection();promise.resolve(null)} }
    AsyncFunction("pickDocument") { promise:Promise -> launchPicker(promise,false) }
    AsyncFunction("captureDocument") { promise:Promise -> launchPicker(promise,true) }
    AsyncFunction("importSyntheticSample") { name:String,promise:Promise -> work(promise){
      checkDevice(name in samples,"INVALID_SAMPLE")
      context.assets.open("schoolflow-test/$name").use{ingest(readBounded(it),true)}
    } }
    AsyncFunction("renderPage") { id:String,page:Int,transform:Map<String,Any?>,promise:Promise -> work(promise){
      checkDevice(foreground,"INTERRUPTED")
      val generation=epoch.get();val bitmap=pageBitmap(id,page,transform)
      try {
        checkDevice(foreground&&generation==epoch.get(),"INTERRUPTED")
        val file=vault.temporary(vault.previews,".png")
        try{FileOutputStream(file).use{checkDevice(bitmap.compress(Bitmap.CompressFormat.PNG,100,it),"IMAGE_UNREADABLE")}}catch(error:Exception){file.delete();throw error}
        if(!foreground||generation!=epoch.get()){file.delete();throw DeviceFailure("INTERRUPTED")}
        mapOf("uri" to Uri.fromFile(file).toString(),"previewId" to file.name,"width" to bitmap.width,"height" to bitmap.height,"page" to page)
      }finally{bitmap.recycle()}
    } }
    AsyncFunction("recognizePage") { id:String,page:Int,transform:Map<String,Any?>,promise:Promise -> work(promise){
      checkDevice(foreground,"INTERRUPTED")
      checkDevice(!ocrOutstanding.get(),"OCR_BUSY")
      val generation=epoch.get();val bitmap=pageBitmap(id,page,transform)
      val recognizer=try{TextRecognition.getClient(JapaneseTextRecognizerOptions.Builder().build())}catch(error:Exception){bitmap.recycle();throw error}
      val width=bitmap.width;val height=bitmap.height
      val released=AtomicBoolean(false)
      val release={if(released.compareAndSet(false,true)){recognizer.close();bitmap.recycle();ocrOutstanding.set(false)}}
      val task=try{ocrOutstanding.set(true);recognizer.process(InputImage.fromBitmap(bitmap,0))}catch(error:Exception){release();throw error}
      // Never recycle a Bitmap still owned by a timed-out ML Kit task. Keep at most
      // one outstanding task until its completion (or process termination).
      task.addOnCompleteListener(java.util.concurrent.Executor{main.post(it)}){release()}
      try {
        val text=Tasks.await(task,30,TimeUnit.SECONDS)
        checkDevice(foreground&&generation==epoch.get(),"INTERRUPTED")
        checkDevice(text.text.length<=200_000 && text.textBlocks.size<=4000,"TEXT_TOO_LARGE")
        val result=mapOf("text" to text.text,"width" to width,"height" to height,"page" to page,"blocks" to text.textBlocks.map{block->mapOf("text" to block.text,"box" to box(block.boundingBox),"lines" to block.lines.map{line->mapOf("text" to line.text,"box" to box(line.boundingBox))})})
        vault.put("doc.$id.ocr.$page",JSONObject(result).toString().toByteArray(Charsets.UTF_8))
        result
      }finally{if(task.isComplete)release()}
    } }
    AsyncFunction("releasePreview") { id:String,promise:Promise -> work(promise){checkDevice(id.matches(Regex("[a-f0-9-]{36}\\.png")),"INVALID_ID");val file=File(vault.previews,id);checkDevice(file.delete()||!file.exists(),"DELETE_FAILED");null} }
    AsyncFunction("deleteDocument") { id:String,promise:Promise -> work(promise){deleteSource(id);null} }
    AsyncFunction("pruneDocuments") { retained:List<String>,promise:Promise -> work(promise){
      checkDevice(retained.size<=2000,"INVALID_ID");retained.forEach{validId(it)}
      documentDirectory.listFiles()?.forEach{file->val id=file.name.removeSuffix(".marker");validId(id);if(id !in retained)deleteSource(id)}
      null
    } }
    OnActivityResult { _,result ->
      if(result.requestCode==REQUEST_PICK||result.requestCode==REQUEST_CAMERA){
        val promise=pending;pending=null
        if(promise!=null){
          val safeError=result.data?.getStringExtra("safeError")
          if(result.resultCode!=Activity.RESULT_OK){acquiring=false;if(safeError!=null)promise.reject(safeError,"カメラを利用できません。権限と設定を確認してください。",null)else promise.resolve(null)}
          else work(promise){
            try {
            sensitive=true;secureWindow()
            if(result.requestCode==REQUEST_CAMERA){
              val name=result.data?.getStringExtra("captureName")?:throw DeviceFailure("CAMERA_CAPTURE_FAILED")
              checkDevice(name.matches(Regex("capture-[a-f0-9-]{36}\\.jpg")),"INVALID_PATH")
              val file=File(vault.staging,name)
              try{FileInputStream(file).use{ingest(readBounded(it),false)}}finally{file.delete()}
            }else importUri(result.data?.data?:throw DeviceFailure("FILE_UNAVAILABLE"))
            } finally { acquiring=false }
          }
        }
      }
    }
  }
  private fun applyWindowProtection(){appContext.currentActivity?.window?.let{if(sensitive)it.addFlags(WindowManager.LayoutParams.FLAG_SECURE)else it.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)}}
  private fun secureWindow(){main.post{applyWindowProtection()}}
  private fun work(promise:Promise,body:()->Any?){executor.execute{try{promise.resolve(body())}catch(error:Throwable){val code=(error as? DeviceFailure)?.safeCode?:"DEVICE_OPERATION_FAILED";promise.reject(code,safeMessage(code),null)}}}
  private fun safeMessage(code:String)=when(code){"LOCAL_FILE_REQUIRED"->"端末に保存されたファイルを選んでください。クラウド上の資料は開きません。";"FILE_TOO_LARGE","IMAGE_TOO_LARGE","PAGE_LIMIT"->"資料が大きすぎます。20MB以下・50ページ以下の資料を選んでください。";"INTERRUPTED"->"操作が中断されました。もう一度お試しください。";"VAULT_CORRUPT","VAULT_KEY_UNAVAILABLE"->"保存データを開けません。自動では削除していません。";else->"プリントを処理できませんでした。別の画像やPDFでお試しください。"}
  private fun launchPicker(promise:Promise,camera:Boolean){main.post{
    try{checkDevice(pending==null&&!acquiring,"BUSY");checkDevice(!startupFailure,"CLEANUP_FAILED");val activity=appContext.currentActivity?:throw DeviceFailure("DEVICE_UNAVAILABLE");pending=promise;acquiring=true
      if(camera)activity.startActivityForResult(Intent(context,PrivateCaptureActivity::class.java),REQUEST_CAMERA)
      else activity.startActivityForResult(Intent(Intent.ACTION_OPEN_DOCUMENT).apply{type="*/*";addCategory(Intent.CATEGORY_OPENABLE);putExtra(Intent.EXTRA_MIME_TYPES,arrayOf("image/jpeg","image/png","application/pdf"));putExtra(Intent.EXTRA_LOCAL_ONLY,true);putExtra(Intent.EXTRA_ALLOW_MULTIPLE,false);addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)},REQUEST_PICK)
    }catch(_:Exception){pending=null;acquiring=false;promise.reject("PICKER_UNAVAILABLE","ファイル選択を開けませんでした。",null)}
  }}
  private fun importUri(uri:Uri):Map<String,Any?>{
    checkDevice(uri.scheme=="content"&&uri.authority in providers&&DocumentsContract.isDocumentUri(context,uri),"LOCAL_FILE_REQUIRED")
    val provider=context.packageManager.resolveContentProvider(uri.authority!!,0)?:throw DeviceFailure("LOCAL_FILE_REQUIRED")
    checkDevice(provider.applicationInfo.flags and (ApplicationInfo.FLAG_SYSTEM or ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)!=0,"LOCAL_FILE_REQUIRED")
    val metadata=context.contentResolver.query(uri,arrayOf(DocumentsContract.Document.COLUMN_FLAGS),null,null,null)?:throw DeviceFailure("LOCAL_FILE_REQUIRED")
    metadata.use{cursor->val column=cursor.getColumnIndex(DocumentsContract.Document.COLUMN_FLAGS);checkDevice(cursor.moveToFirst()&&column>=0&&!cursor.isNull(column),"LOCAL_FILE_REQUIRED");val flags=cursor.getInt(column);checkDevice(flags and (DocumentsContract.Document.FLAG_VIRTUAL_DOCUMENT or DocumentsContract.Document.FLAG_PARTIAL)==0,"LOCAL_FILE_REQUIRED")}
    val descriptor=context.contentResolver.openFileDescriptor(uri,"r")?:throw DeviceFailure("FILE_UNAVAILABLE")
    ParcelFileDescriptor.AutoCloseInputStream(descriptor).use{stream->checkDevice((Os.fstat(descriptor.fileDescriptor).st_mode and OsConstants.S_IFMT)==OsConstants.S_IFREG,"LOCAL_FILE_REQUIRED");checkDevice(descriptor.statSize in 1..MAX_BYTES.toLong(),"FILE_TOO_LARGE");return ingest(readBounded(stream),false)}
  }
  private fun readBounded(input:InputStream):ByteArray {val out=ByteArrayOutputStream();val buffer=ByteArray(64*1024);val start=SystemClock.elapsedRealtime();while(true){checkDevice(SystemClock.elapsedRealtime()-start<15_000,"READ_TIMEOUT");val read=input.read(buffer);if(read<0)break;checkDevice(out.size()+read<=MAX_BYTES,"FILE_TOO_LARGE");out.write(buffer,0,read)};checkDevice(out.size()>0,"EMPTY_FILE");return out.toByteArray()}
  private fun ingest(bytes:ByteArray,synthetic:Boolean):Map<String,Any?>{
    var id:String?=null
    try{
      val mime=when{bytes.size>=5&&String(bytes,0,5,Charsets.US_ASCII)=="%PDF-"->"application/pdf";bytes.size>=8&&bytes.copyOfRange(0,8).contentEquals(byteArrayOf(-119,80,78,71,13,10,26,10))->"image/png";bytes.size>=3&&bytes[0]==(-1).toByte()&&bytes[1]==(-40).toByte()&&bytes[2]==(-1).toByte()->"image/jpeg";else->throw DeviceFailure("UNSUPPORTED_FILE")}
      var count=1;var width:Int?=null;var height:Int?=null
      if(mime=="application/pdf"){val file=vault.temporary(vault.staging,".pdf");try{file.writeBytes(bytes);count=PdfSandbox.process(context,file,0,null).getInt("pageCount")}finally{file.delete()}}
      else{val options=imageBounds(bytes);width=options.outWidth;height=options.outHeight}
      id=UUID.randomUUID().toString();File(documentDirectory,"$id.marker").apply{createNewFile()}
      val result=mapOf("id" to id,"mime" to mime,"pageCount" to count,"byteCount" to bytes.size,"width" to width,"height" to height,"synthetic" to synthetic)
      vault.put("doc.$id.original",bytes);vault.put("doc.$id.meta",JSONObject(result).toString().toByteArray(Charsets.UTF_8));return result
    }catch(error:Exception){id?.let{runCatching{deleteSource(it)}};throw error}finally{bytes.fill(0)}
  }
  private fun validId(id:String){checkDevice(id.matches(Regex("[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}")),"INVALID_ID")}
  private fun deleteSource(id:String){validId(id);vault.remove("doc.$id.original");vault.remove("doc.$id.meta");for(page in 1..50)vault.remove("doc.$id.ocr.$page");val marker=File(documentDirectory,"$id.marker");checkDevice(marker.delete()||!marker.exists(),"DELETE_FAILED");vault.clearDirectory(vault.previews)}
  private fun imageBounds(bytes:ByteArray):BitmapFactory.Options{val options=BitmapFactory.Options().apply{inJustDecodeBounds=true};BitmapFactory.decodeByteArray(bytes,0,bytes.size,options);checkDevice(options.outWidth in 1..12000&&options.outHeight in 1..12000&&options.outWidth.toLong()*options.outHeight<=25_000_000,"IMAGE_TOO_LARGE");checkDevice(options.outMimeType in setOf("image/png","image/jpeg"),"UNSUPPORTED_FILE");return options}
  private fun pageBitmap(id:String,page:Int,transform:Map<String,Any?>):Bitmap{
    validId(id);val metaBytes=vault.get("doc.$id.meta")?:throw DeviceFailure("NOT_FOUND");val meta=try{JSONObject(String(metaBytes,Charsets.UTF_8))}finally{metaBytes.fill(0)}
    checkDevice(page in 1..meta.getInt("pageCount"),"INVALID_PAGE")
    val original=vault.get("doc.$id.original")?:throw DeviceFailure("NOT_FOUND")
    val bitmap:Bitmap
    try{
      if(meta.getString("mime")=="application/pdf"){
        val input=vault.temporary(vault.staging,".pdf");val output=vault.temporary(vault.staging,".png")
        try{input.writeBytes(original);PdfSandbox.process(context,input,page,output);bitmap=BitmapFactory.decodeFile(output.path)?:throw DeviceFailure("INVALID_PDF")}finally{input.delete();output.delete()}
      }else{
        val bounds=imageBounds(original);var sample=1;while((bounds.outWidth/sample).toLong()*(bounds.outHeight/sample)>4_000_000)sample*=2
        val decoded=BitmapFactory.decodeByteArray(original,0,original.size,BitmapFactory.Options().apply{inSampleSize=sample;inPreferredConfig=Bitmap.Config.ARGB_8888})?:throw DeviceFailure("IMAGE_UNREADABLE")
        val orientation=ByteArrayInputStream(original).use{ExifInterface(it).getAttributeInt(ExifInterface.TAG_ORIENTATION,ExifInterface.ORIENTATION_NORMAL)}
        val matrix=Matrix();when(orientation){2->matrix.setScale(-1f,1f);3->matrix.setRotate(180f);4->matrix.setScale(1f,-1f);5->{matrix.setRotate(90f);matrix.postScale(-1f,1f)};6->matrix.setRotate(90f);7->{matrix.setRotate(-90f);matrix.postScale(-1f,1f)};8->matrix.setRotate(-90f)}
        bitmap=Bitmap.createBitmap(decoded,0,0,decoded.width,decoded.height,matrix,true);if(bitmap!==decoded)decoded.recycle()
      }
    }finally{original.fill(0)}
    return applyTransform(bitmap,transform)
  }
  private fun applyTransform(input:Bitmap,transform:Map<String,Any?>):Bitmap{
    var bitmap=input
    try{
      val rotation=(transform["rotation"] as? Number)?.toDouble()?:0.0;val deskew=(transform["deskewDegrees"] as? Number)?.toDouble()?:0.0
      checkDevice(rotation in listOf(0.0,90.0,180.0,270.0)&&deskew.isFinite()&&deskew in -15.0..15.0,"INVALID_TRANSFORM")
      @Suppress("UNCHECKED_CAST") val crop=transform["crop"] as? Map<String,Any?>
      if(crop!=null){val x=(crop["x"] as? Number)?.toDouble()?:-1.0;val y=(crop["y"] as? Number)?.toDouble()?:-1.0;val w=(crop["width"] as? Number)?.toDouble()?:0.0;val h=(crop["height"] as? Number)?.toDouble()?:0.0;checkDevice(listOf(x,y,w,h).all{it.isFinite()}&&x>=0&&y>=0&&w>0&&h>0&&x+w<=1.000001&&y+h<=1.000001,"INVALID_TRANSFORM");val left=(x*bitmap.width).toInt();val top=(y*bitmap.height).toInt();val width=min(bitmap.width-left,max(1,(w*bitmap.width).toInt()));val height=min(bitmap.height-top,max(1,(h*bitmap.height).toInt()));checkDevice(width>=8&&height>=8,"INVALID_TRANSFORM");val next=Bitmap.createBitmap(bitmap,left,top,width,height);if(next!==bitmap)bitmap.recycle();bitmap=next}
      if(rotation+deskew!=0.0){val matrix=Matrix().apply{setRotate((rotation+deskew).toFloat())};val rotated=Bitmap.createBitmap(bitmap,0,0,bitmap.width,bitmap.height,matrix,true);if(rotated!==bitmap)bitmap.recycle();bitmap=rotated}
      if(bitmap.width.toLong()*bitmap.height>4_000_000){val factor=sqrt(4_000_000.0/(bitmap.width.toDouble()*bitmap.height));val next=Bitmap.createScaledBitmap(bitmap,max(1,(bitmap.width*factor).toInt()),max(1,(bitmap.height*factor).toInt()),true);if(next!==bitmap)bitmap.recycle();bitmap=next}
      return bitmap
    }catch(error:Throwable){bitmap.recycle();throw error}
  }
  private fun box(rect:Rect?)=mapOf("x" to (rect?.left?:0),"y" to (rect?.top?:0),"width" to (rect?.width()?:0),"height" to (rect?.height()?:0))
  companion object {private const val MAX_BYTES=20*1024*1024;private const val REQUEST_PICK=57961;private const val REQUEST_CAMERA=57962}
}
