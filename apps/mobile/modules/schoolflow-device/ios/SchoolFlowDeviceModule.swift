import ExpoModulesCore
import Foundation
import UIKit
import Vision
import PDFKit
import ImageIO

public final class SchoolFlowDeviceModule: Module {
  private let queue = DispatchQueue(label: "schoolflow.device", qos: .userInitiated)
  private var storage: PrivateVault?
  private var cameraDelegate: PrivateCameraDelegate?
  private var privacyCover: UIView?
  private var sensitive = true
  private var startupFailure = false
  private let lifecycleLock = NSLock()
  private var foreground = true
  private var generation: UInt64 = 0
  private let samples: Set<String> = ["parent-notice.png", "parent-notice.jpg", "parent-notice.pdf", "parent-dark.png", "parent-tilted.png", "parent-small.png"]
  private func vault() throws -> PrivateVault { if let storage { return storage }; let value = try PrivateVault(); storage = value; return value }

  public func definition() -> ModuleDefinition {
    Name("SchoolFlowDevice")
    OnCreate { self.queue.async { do { try self.vault().cleanup(); try self.vault().recoverKeys() } catch { self.startupFailure = true } } }
    OnAppEntersBackground {
      self.changeLifecycle(active: false)
      self.coverSensitiveView()
      self.queue.async { try? self.vault().cleanup() }
    }
    OnAppEntersForeground { self.changeLifecycle(active: true); self.privacyCover?.removeFromSuperview(); self.privacyCover = nil }
    AsyncFunction("capabilities") { (promise: Promise) in self.work(promise) {
      try requireDevice(!self.startupFailure, "CLEANUP_FAILED")
      let request = VNRecognizeTextRequest(); request.revision = VNRecognizeTextRequestRevision3; request.recognitionLevel = .accurate
      try requireDevice(try request.supportedRecognitionLanguages().contains("ja-JP"), "JAPANESE_MODEL_UNAVAILABLE")
      let camera = DispatchQueue.main.sync { UIImagePickerController.isSourceTypeAvailable(.camera) }
      return ["platform": "ios", "ocr": "apple-vision-japanese", "localOnly": true, "encrypted": true, "maxBytes": 20*1024*1024, "maxPages": 50, "maxPixels": 25_000_000, "camera": camera, "pdf": true]
    } }
    AsyncFunction("getItem") { (key: String, promise: Promise) in self.work(promise) { guard let data = try self.vault().get("state.\(key)") else { return nil }; guard let value = String(data: data, encoding: .utf8) else { throw DeviceFailure.safe("VAULT_CORRUPT") }; return value } }
    AsyncFunction("setItem") { (key: String, value: String, promise: Promise) in self.work(promise) { let data = Data(value.utf8); try requireDevice(data.count <= 8*1024*1024, "STATE_TOO_LARGE"); try self.vault().put("state.\(key)", data); return nil } }
    AsyncFunction("removeItem") { (key: String, promise: Promise) in self.work(promise) { try self.vault().remove("state.\(key)"); return nil } }
    AsyncFunction("cleanup") { (promise: Promise) in self.changeLifecycle(); self.work(promise) { try self.vault().cleanup(); return nil } }
    AsyncFunction("reset") { (promise: Promise) in self.changeLifecycle(); self.work(promise) { try self.vault().reset(); return nil } }
    AsyncFunction("setSensitiveMode") { (enabled: Bool) in self.sensitive = enabled }.runOnQueue(.main)
    // UIDocumentPicker can materialize cloud documents before its delegate runs.
    // Do not invoke it until an OS-supported local-only selection contract is available.
    AsyncFunction("pickDocument") { (promise: Promise) in promise.reject("LOCAL_PICKER_UNAVAILABLE", "iPhoneでは端末内だけに限定したファイル選択を保証できないため、撮影をご利用ください。") }
    AsyncFunction("captureDocument") { (promise: Promise) in
      guard self.cameraDelegate == nil, let controller = self.appContext?.utilities?.currentViewController(), UIImagePickerController.isSourceTypeAvailable(.camera) else { promise.reject("CAMERA_UNAVAILABLE", "カメラを開けませんでした。"); return }
      let picker = UIImagePickerController(); picker.sourceType = .camera; picker.mediaTypes = ["public.image"]; picker.allowsEditing = false
      let delegate = PrivateCameraDelegate { [weak self] image in
        guard let self else { promise.reject("INTERRUPTED", "操作が中断されました。"); return }
        self.cameraDelegate = nil
        guard let image else { promise.resolve(nil); return }
        self.sensitive = true
        self.work(promise) {
          try requireDevice(image.size.width * image.scale * image.size.height * image.scale <= 25_000_000, "IMAGE_TOO_LARGE")
          guard let data = image.jpegData(compressionQuality: 0.92) else { throw DeviceFailure.safe("IMAGE_UNREADABLE") }
          return try self.ingest(data, synthetic: false)
        }
      }
      self.cameraDelegate = delegate; picker.delegate = delegate; controller.present(picker, animated: true)
    }.runOnQueue(.main)
    AsyncFunction("importSyntheticSample") { (name: String, promise: Promise) in self.work(promise) {
      try requireDevice(self.samples.contains(name), "INVALID_SAMPLE")
      let container = Bundle(for: SchoolFlowDeviceModule.self)
      guard let bundleURL = container.url(forResource: "SchoolFlowDeviceSamples", withExtension: "bundle"), let bundle = Bundle(url: bundleURL), let url = bundle.url(forResource: (name as NSString).deletingPathExtension, withExtension: (name as NSString).pathExtension) else { throw DeviceFailure.safe("SAMPLE_UNAVAILABLE") }
      return try self.ingest(Data(contentsOf: url), synthetic: true)
    } }
    AsyncFunction("renderPage") { (id: String, page: Int, transform: [String: Any], promise: Promise) in self.work(promise) {
      let generation = try self.processingGeneration()
      let image = try self.pageImage(id, page: page, transform: transform)
      guard let data = UIImage(cgImage: image).pngData() else { throw DeviceFailure.safe("IMAGE_UNREADABLE") }
      let previewId = UUID().uuidString.lowercased() + ".png"
      let file = try self.vault().previews.appendingPathComponent(previewId)
      try self.checkGeneration(generation)
      try data.write(to: file, options: [.atomic, .completeFileProtection]); try self.vault().protect(file)
      do { try self.checkGeneration(generation) } catch { try? FileManager.default.removeItem(at: file); throw error }
      return ["uri": file.absoluteString, "previewId": previewId, "width": image.width, "height": image.height, "page": page]
    } }
    AsyncFunction("recognizePage") { (id: String, page: Int, transform: [String: Any], promise: Promise) in self.work(promise) {
      let generation = try self.processingGeneration()
      let image = try self.pageImage(id, page: page, transform: transform)
      let request = VNRecognizeTextRequest(); request.revision = VNRecognizeTextRequestRevision3; request.recognitionLevel = .accurate; request.usesLanguageCorrection = false
      try requireDevice(try request.supportedRecognitionLanguages().contains("ja-JP"), "JAPANESE_MODEL_UNAVAILABLE")
      request.recognitionLanguages = ["ja-JP", "en-US"]
      let timeout = DispatchWorkItem { request.cancel() }; DispatchQueue.global().asyncAfter(deadline: .now() + 30, execute: timeout)
      defer { timeout.cancel() }
      try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
      let observations = request.results ?? []
      try requireDevice(observations.count <= 4000, "TEXT_TOO_LARGE")
      let blocks: [[String: Any]] = observations.compactMap { observation in
        guard let candidate = observation.topCandidates(1).first else { return nil }
        let r = observation.boundingBox
        let box: [String: Any] = ["x": r.minX * Double(image.width), "y": (1-r.maxY) * Double(image.height), "width": r.width * Double(image.width), "height": r.height * Double(image.height)]
        return ["text": candidate.string, "box": box, "lines": [["text": candidate.string, "box": box]]]
      }
      let text = blocks.compactMap { $0["text"] as? String }.joined(separator: "\n"); try requireDevice(text.count <= 200_000, "TEXT_TOO_LARGE")
      let result: [String: Any] = ["text": text, "blocks": blocks, "width": image.width, "height": image.height, "page": page]
      try self.checkGeneration(generation)
      try self.vault().put("doc.\(id).ocr.\(page)", JSONSerialization.data(withJSONObject: result))
      try self.checkGeneration(generation)
      return result
    } }
    AsyncFunction("releasePreview") { (id: String, promise: Promise) in self.work(promise) { try requireDevice(id.range(of: "^[a-f0-9-]{36}\\.png$", options: .regularExpression) != nil, "INVALID_ID"); let file = try self.vault().previews.appendingPathComponent(id); if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }; return nil } }
    AsyncFunction("deleteDocument") { (id: String, promise: Promise) in self.work(promise) { try self.deleteSource(id); return nil } }
    AsyncFunction("pruneDocuments") { (retained: [String], promise: Promise) in self.work(promise) {
      try requireDevice(retained.count <= 2000, "INVALID_ID"); try retained.forEach { try self.validId($0) }
      for file in try FileManager.default.contentsOfDirectory(at: self.vault().documents, includingPropertiesForKeys: nil) { let id = file.deletingPathExtension().lastPathComponent; try self.validId(id); if !retained.contains(id) { try self.deleteSource(id) } }
      return nil
    } }
  }
  private func changeLifecycle(active: Bool? = nil) {
    lifecycleLock.lock(); defer { lifecycleLock.unlock() }
    if let active { foreground = active }
    generation &+= 1
  }
  private func processingGeneration() throws -> UInt64 {
    lifecycleLock.lock(); defer { lifecycleLock.unlock() }
    try requireDevice(foreground, "INTERRUPTED"); return generation
  }
  private func checkGeneration(_ expected: UInt64) throws {
    lifecycleLock.lock(); defer { lifecycleLock.unlock() }
    try requireDevice(foreground && generation == expected, "INTERRUPTED")
  }
  private func work(_ promise: Promise, _ block: @escaping () throws -> Any?) { queue.async { do { promise.resolve(try block()) } catch { let code: String; if case DeviceFailure.safe(let safe) = error { code = safe } else { code = "DEVICE_OPERATION_FAILED" }; promise.reject(code, code == "DEVICE_PASSCODE_REQUIRED" ? "保存するにはiPhoneのパスコードを設定してください。" : "プリントを処理できませんでした。保存済みの資料は自動で削除していません。") } } }
  private func validId(_ id: String) throws { try requireDevice(id.range(of: "^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$", options: .regularExpression) != nil, "INVALID_ID") }
  private func deleteSource(_ id: String) throws { try validId(id); let store = try vault(); try store.remove("doc.\(id).original"); try store.remove("doc.\(id).meta"); for page in 1...50 { try store.remove("doc.\(id).ocr.\(page)") }; let marker = store.documents.appendingPathComponent(id + ".marker"); if FileManager.default.fileExists(atPath: marker.path) { try FileManager.default.removeItem(at: marker) }; try store.cleanup() }
  private func ingest(_ data: Data, synthetic: Bool) throws -> [String: Any] {
    try requireDevice(!data.isEmpty && data.count <= 20*1024*1024, "FILE_TOO_LARGE")
    let mime: String; var count = 1; var width = 0; var height = 0
    if data.prefix(5) == Data("%PDF-".utf8) {
      mime = "application/pdf"
      // Only bundled test PDFs reach iOS in this beta. Untrusted document picking is disabled.
      try requireDevice(synthetic, "LOCAL_PICKER_UNAVAILABLE")
      guard let document = PDFDocument(data: data), !document.isEncrypted else { throw DeviceFailure.safe("INVALID_PDF") }
      count = document.pageCount; try requireDevice(count > 0 && count <= 50, "PAGE_LIMIT")
    } else {
      if data.prefix(8) == Data([137,80,78,71,13,10,26,10]) { mime = "image/png" } else if data.prefix(3) == Data([255,216,255]) { mime = "image/jpeg" } else { throw DeviceFailure.safe("UNSUPPORTED_FILE") }
      let dimensions = try imageDimensions(data); width = dimensions.0; height = dimensions.1
    }
    let id = UUID().uuidString.lowercased(); let store = try vault(); let marker = store.documents.appendingPathComponent(id + ".marker")
    try Data().write(to: marker, options: [.atomic, .completeFileProtection]); try store.protect(marker)
    let result: [String: Any] = ["id": id, "mime": mime, "pageCount": count, "byteCount": data.count, "width": width, "height": height, "synthetic": synthetic]
    do { try store.put("doc.\(id).original", data); try store.put("doc.\(id).meta", JSONSerialization.data(withJSONObject: result)); return result }
    catch { try? deleteSource(id); throw error }
  }
  private func imageDimensions(_ data: Data) throws -> (Int, Int) {
    guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary), CGImageSourceGetCount(source) == 1, let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any], let width = properties[kCGImagePropertyPixelWidth] as? Int, let height = properties[kCGImagePropertyPixelHeight] as? Int else { throw DeviceFailure.safe("IMAGE_UNREADABLE") }
    try requireDevice(width > 0 && height > 0 && width <= 12000 && height <= 12000 && Int64(width)*Int64(height) <= 25_000_000, "IMAGE_TOO_LARGE")
    return (width, height)
  }
  private func pageImage(_ id: String, page: Int, transform: [String: Any]) throws -> CGImage {
    try validId(id); let store = try vault()
    guard let metadata = try store.get("doc.\(id).meta"), let meta = try JSONSerialization.jsonObject(with: metadata) as? [String: Any], let count = meta["pageCount"] as? Int, let data = try store.get("doc.\(id).original") else { throw DeviceFailure.safe("NOT_FOUND") }
    try requireDevice(page > 0 && page <= count, "INVALID_PAGE")
    let source: CGImage
    if meta["mime"] as? String == "application/pdf" {
      guard let document = PDFDocument(data: data), !document.isEncrypted, let pdfPage = document.page(at: page-1) else { throw DeviceFailure.safe("INVALID_PDF") }
      let bounds = pdfPage.bounds(for: .mediaBox)
      try requireDevice(bounds.width.isFinite && bounds.height.isFinite && bounds.width > 0 && bounds.height > 0 && bounds.width <= 20000 && bounds.height <= 20000 && max(bounds.width,bounds.height)/min(bounds.width,bounds.height) <= 30, "INVALID_PDF")
      let scale = min(2.5, min(2600/max(bounds.width,bounds.height), sqrt(4_000_000/(bounds.width*bounds.height))))
      let format = UIGraphicsImageRendererFormat(); format.scale = 1; format.opaque = true
      let renderedSize = CGSize(width: max(1,bounds.width*scale), height: max(1,bounds.height*scale))
      let image = UIGraphicsImageRenderer(size: renderedSize, format: format).image { renderer in
        UIColor.white.setFill(); renderer.fill(CGRect(origin: .zero, size: renderedSize))
        renderer.cgContext.translateBy(x: 0, y: bounds.height*scale); renderer.cgContext.scaleBy(x: scale, y: -scale); pdfPage.draw(with: .mediaBox, to: renderer.cgContext)
      }
      guard let cgImage = image.cgImage else { throw DeviceFailure.safe("INVALID_PDF") }; source = cgImage
    } else {
      let dimensions = try imageDimensions(data)
      let factor = min(1,sqrt(4_000_000/Double(dimensions.0*dimensions.1)))
      guard let decoder = CGImageSourceCreateWithData(data as CFData,nil), let image = CGImageSourceCreateThumbnailAtIndex(decoder,0,[kCGImageSourceCreateThumbnailFromImageAlways:true,kCGImageSourceCreateThumbnailWithTransform:true,kCGImageSourceShouldCacheImmediately:true,kCGImageSourceThumbnailMaxPixelSize:max(1,Int(Double(max(dimensions.0,dimensions.1))*factor))] as CFDictionary) else { throw DeviceFailure.safe("IMAGE_UNREADABLE") }; source = image
    }
    return try transformed(source, options: transform)
  }
  private func transformed(_ source: CGImage, options: [String: Any]) throws -> CGImage {
    let rotation = (options["rotation"] as? NSNumber)?.doubleValue ?? 0; let deskew = (options["deskewDegrees"] as? NSNumber)?.doubleValue ?? 0
    try requireDevice([0,90,180,270].contains(rotation) && deskew.isFinite && abs(deskew) <= 15, "INVALID_TRANSFORM")
    var image = source
    if let crop = options["crop"] as? [String: NSNumber] {
      let x=crop["x"]?.doubleValue ?? -1, y=crop["y"]?.doubleValue ?? -1, w=crop["width"]?.doubleValue ?? 0, h=crop["height"]?.doubleValue ?? 0
      try requireDevice([x,y,w,h].allSatisfy(\.isFinite) && x>=0 && y>=0 && w>0 && h>0 && x+w<=1.000001 && y+h<=1.000001, "INVALID_TRANSFORM")
      let rect=CGRect(x:x*Double(image.width),y:y*Double(image.height),width:w*Double(image.width),height:h*Double(image.height)).integral
      try requireDevice(rect.width>=8 && rect.height>=8,"INVALID_TRANSFORM")
      guard let cropped=image.cropping(to:rect) else { throw DeviceFailure.safe("INVALID_TRANSFORM") };image=cropped
    }
    let radians=(rotation+deskew)*Double.pi/180
    let rectangle=CGRect(x:0,y:0,width:Double(image.width),height:Double(image.height)).applying(CGAffineTransform(rotationAngle:radians))
    let scale=min(1,sqrt(4_000_000/(rectangle.width*rectangle.height)))
    let size=CGSize(width:max(1,ceil(rectangle.width*scale)),height:max(1,ceil(rectangle.height*scale)))
    let format=UIGraphicsImageRendererFormat();format.scale=1;format.opaque=true
    let result=UIGraphicsImageRenderer(size:size,format:format).image{renderer in
      UIColor.white.setFill();renderer.fill(CGRect(origin:.zero,size:size));renderer.cgContext.translateBy(x:size.width/2,y:size.height/2);renderer.cgContext.scaleBy(x:scale,y:scale);renderer.cgContext.rotate(by:radians);UIImage(cgImage:image).draw(in:CGRect(x:-Double(image.width)/2,y:-Double(image.height)/2,width:Double(image.width),height:Double(image.height)))
    }
    guard let cgImage=result.cgImage else{throw DeviceFailure.safe("IMAGE_UNREADABLE")};return cgImage
  }
  private func coverSensitiveView() { guard sensitive, let view = appContext?.utilities?.currentViewController()?.view else { return }; let cover = UIView(frame:view.bounds);cover.backgroundColor = .systemBackground;cover.autoresizingMask = [.flexibleWidth,.flexibleHeight];view.addSubview(cover);privacyCover = cover }
}

private final class PrivateCameraDelegate: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
  private let complete: (UIImage?) -> Void
  init(complete: @escaping (UIImage?) -> Void) { self.complete=complete }
  func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { picker.dismiss(animated:true){self.complete(nil)} }
  func imagePickerController(_ picker: UIImagePickerController,didFinishPickingMediaWithInfo info:[UIImagePickerController.InfoKey:Any]) { let image=info[.originalImage] as? UIImage;picker.dismiss(animated:true){self.complete(image)} }
}
