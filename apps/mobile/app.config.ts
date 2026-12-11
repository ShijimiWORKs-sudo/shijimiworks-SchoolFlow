import type {ExpoConfig} from 'expo/config';

if(process.env.SCHOOLFLOW_MODE && process.env.SCHOOLFLOW_MODE!=='parent-local')throw new Error('This build only supports the on-device parent beta.');
const projectId=process.env.SCHOOLFLOW_EAS_PROJECT_ID;
if(projectId&&!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(projectId))throw new Error('Invalid registered EAS project ID.');
const config:ExpoConfig={
  name:'SchoolFlow',slug:'schoolflow-mobile-preview',version:'0.2.0',
  orientation:'default',userInterfaceStyle:'light',
  icon:'./assets/icon.png',
  ios:{bundleIdentifier:'jp.shijimiworks.schoolflow.preview',buildNumber:'3',supportsTablet:true,infoPlist:{ITSAppUsesNonExemptEncryption:false,NSCameraUsageDescription:'学校プリントを撮影し、このスマートフォン内で文字を読み取ります。',NSCalendarsUsageDescription:'確認した予定だけを選択した家族のカレンダーへ登録します。',NSCalendarsFullAccessUsageDescription:'登録先の選択と、SchoolFlowから登録した予定の確認・変更・削除に利用します。'}},
  android:{package:'jp.shijimiworks.schoolflow.preview',versionCode:3,allowBackup:false,permissions:['android.permission.CAMERA','android.permission.READ_CALENDAR','android.permission.WRITE_CALENDAR'],
    blockedPermissions:['android.permission.SYSTEM_ALERT_WINDOW','android.permission.INTERNET','android.permission.ACCESS_NETWORK_STATE','android.permission.RECORD_AUDIO','android.permission.READ_EXTERNAL_STORAGE','android.permission.WRITE_EXTERNAL_STORAGE','android.permission.MANAGE_EXTERNAL_STORAGE','android.permission.READ_MEDIA_IMAGES','android.permission.READ_MEDIA_VIDEO','android.permission.READ_MEDIA_AUDIO','com.google.android.gms.permission.AD_ID'],
    adaptiveIcon:{foregroundImage:'./assets/adaptive-icon.png',backgroundColor:'#EEF3ED'}},
  updates:{enabled:false,checkAutomatically:'NEVER',fallbackToCacheTimeout:0},
  plugins:['expo-sqlite','./plugins/with-preview-signing.cjs','./plugins/with-parent-privacy.cjs'],
  extra:{schoolflowMode:'parent-local',cloudConnected:false,...(projectId?{eas:{projectId}}:{})},
};
export default config;
