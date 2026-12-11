import {requireOptionalNativeModule} from 'expo-modules-core';

export type DeviceMime='image/jpeg'|'image/png'|'application/pdf';
export type SyntheticSample='parent-notice.png'|'parent-notice.jpg'|'parent-notice.pdf'|'parent-dark.png'|'parent-tilted.png'|'parent-small.png';
export interface ImportedSource {id:string;mime:DeviceMime;pageCount:number;byteCount:number;width?:number;height?:number;synthetic:boolean;}
/** Crop coordinates refer to the EXIF-upright original, before rotation/deskew. */
export interface PageTransform {rotation:0|90|180|270;crop?:{x:number;y:number;width:number;height:number};deskewDegrees?:number;}
export interface DeviceBox {x:number;y:number;width:number;height:number;}
export interface RecognizedLine {text:string;box:DeviceBox;}
export interface RecognizedBlock {text:string;box:DeviceBox;lines:RecognizedLine[];}
export interface RecognizedPage {text:string;blocks:RecognizedBlock[];width:number;height:number;page:number;}
/** uri is an app-private temporary preview. Never persist or share it. */
export interface RenderedPage {uri:string;previewId:string;width:number;height:number;page:number;}
export interface DeviceCapabilities {platform:'android'|'ios';ocr:'mlkit-bundled-japanese'|'apple-vision-japanese';localOnly:true;encrypted:true;maxBytes:number;maxPages:number;maxPixels:number;camera:boolean;pdf:boolean;}
export interface SchoolFlowDeviceApi {
  capabilities():Promise<DeviceCapabilities>;
  pickDocument():Promise<ImportedSource|null>;
  captureDocument():Promise<ImportedSource|null>;
  importSyntheticSample(name:SyntheticSample):Promise<ImportedSource>;
  renderPage(id:string,page:number,transform:PageTransform):Promise<RenderedPage>;
  recognizePage(id:string,page:number,transform:PageTransform):Promise<RecognizedPage>;
  releasePreview(previewId:string):Promise<void>;
  deleteDocument(id:string):Promise<void>;
  /** Call only after successful validation/loading of durable application state. */
  pruneDocuments(retainedIds:string[]):Promise<void>;
  /** Keep true while any real OCR/history/item is visible, including after original deletion. */
  setSensitiveMode(enabled:boolean):Promise<void>;
  cleanup():Promise<void>;
  reset():Promise<void>;
  /** StringStore-compatible. Values and keys' filenames are protected by the native vault. */
  getItem(key:string):Promise<string|null>;
  setItem(key:string,value:string):Promise<void>;
  removeItem(key:string):Promise<void>;
}
const native=requireOptionalNativeModule<SchoolFlowDeviceApi>('SchoolFlowDevice');
function unavailable():never {throw new Error('この機能はSchoolFlowのインストール版で利用できます。');}
export const SchoolFlowDevice:SchoolFlowDeviceApi=native??new Proxy({} as SchoolFlowDeviceApi,{get:()=>async()=>unavailable()});
export default SchoolFlowDevice;
