# 端末内読み取りの追加設計

確認日: 2026-12-11（日本時間）。対象は一般保護者向け Android ベータ版。従来の Web／DB／API／Worker を呼ばない。実資料を GitHub、外部 OCR、外部 AI へ送る経路は設けない。

## 採用方式と公式根拠

| 対象 | 採用・理由 | 費用・制約・権限 | 公式出典 |
| --- | --- | --- | --- |
| Android 日本語読み取り | `com.google.mlkit:text-recognition-japanese:16.0.1` を APK に同梱。モデル取得型 artifact を直接指定しない。内部には Google Play Services の共通・日本語 API への推移依存があるため、依存名だけで同梱を判定せず APK 内モデルを検証 | ML Kit は無償の端末内 SDK。モデルを含むため容量が増加。文書の照明、解像度、傾きに依存し、内容の正しさを保証しない。API 認証鍵・通信権限不要 | [Text Recognition Android](https://developers.google.com/ml-kit/vision/text-recognition/v2/android)、[ML Kit](https://developers.google.com/ml-kit) |
| Android 撮影 | CameraX 1.5.3 のアプリ内非公開 Activity。カメラアプリへの Intent、MediaStore 登録、ギャラリー保存は行わない | CAMERA 権限を撮影時に要求。拒否時は原文を含まない案内。外部ストレージ・写真ライブラリ・録音権限不要 | [CameraX image capture](https://developer.android.com/media/camera/camerax/take-photo)、[AndroidX stable releases](https://developer.android.com/jetpack/androidx/versions/stable-channel) |
| Android ファイル選択 | ACTION_OPEN_DOCUMENT＋EXTRA_LOCAL_ONLY。受取後も OS の外部ストレージ／Downloads／Media の DocumentsProvider だけを許可 | local-only extra だけを信用しない。authority、システム provider、document URI、virtual／partial flag、通常ファイル FD を検査。第三者クラウド provider とパイプを拒否。選んだ資料のアクセスを永続取得しない | [Common intents](https://developer.android.com/guide/components/intents-common) |
| Android PDF | OS PdfRenderer を `isolatedProcess=true` の非公開 Service で動かす | 本体のファイル権限・通信権限を持たない UID。原本 read FD と出力 FD だけを渡す。Service 内 watchdog と親側期限を設ける。OS の PDF デコーダ更新は端末の更新状況に依存 | [PdfRenderer](https://developer.android.com/reference/android/graphics/pdf/PdfRenderer)、[Service isolatedProcess](https://developer.android.com/guide/topics/manifest/service-element#isolated) |
| iOS | Apple Vision `VNRecognizeTextRequest` revision 3 の日本語を実行時に確認。PDFKit は同梱試料に限定 | iOS 16.4 以上を podspec に指定。Apple の標準 framework に処理件数課金はない。日本語未対応の環境は停止。Swift の署名なし Simulator コンパイルは CI で確認。署名 IPA／実機は未検証 | [Vision text recognition](https://developer.apple.com/documentation/vision/vnrecognizetextrequest)、[PDFKit](https://developer.apple.com/documentation/pdfkit) |
| Expo 接続 | ローカル Expo Module を Kotlin／Swift で実装。既存 New Architecture に自動リンク | Expo Go では動かない。署名済み native build が必要。外部 OCR React Native wrapper は追加しない | [Custom native code](https://docs.expo.dev/workflow/customizing/)、[Expo Modules API](https://docs.expo.dev/modules/overview/) |

利用規約上 ML Kit は入力・出力を Google サーバーへ送らず端末内処理する一方、SDK の性能・利用指標や更新に関する通信は別に記載されている。そのため「同梱モデルだから一切通信しない」とは説明しない。本 APK は INTERNET と ACCESS_NETWORK_STATE を manifest merge で除外し、native capabilities でも INTERNET が許可されているビルドを拒否する。実 APK の権限・オンライン通信監視を別途確認する。[ML Kit Terms & Privacy](https://developers.google.com/ml-kit/terms)

## 入出力契約

実装は `apps/mobile/modules/schoolflow-device/index.ts` が正本。

- `pickDocument()`／`captureDocument()`／`importSyntheticSample(name)` は暗号化保存後に UUID、MIME、ページ数、サイズ、synthetic 区分だけを返す。
- `renderPage(id,page,transform)` は表示用一時 URI と previewId を返す。URI は保存状態や共有データに含めない。
- `recognizePage(id,page,transform)` は処理後画像に対応した全文・ブロック・行・左上原点の画素座標を返す。端末内解析担当が原文と候補の対応を保存し、本人確認前には確定しない。
- `rotation` は 0／90／180／270 度、`deskewDegrees` は −15〜15 度。crop は EXIF 補正済みの元画像に対する 0〜1 の矩形。crop→回転・傾き→画素制限の順。
- `getItem/setItem/removeItem` は暗号化された StringStore。画面の資料、訂正履歴、確定項目、設定もこの adapter に保存する。実資料を従来の合成デモ SQLite に保存してはならない。
- `deleteDocument` は native 原本・OCR・preview を削除する。アプリ状態・外部予定の削除とは別。`reset` はこの native vault の鍵と内容を削除する。
- `pruneDocuments` は**保存状態の正常な読み込みと検証が成功した時だけ**呼ぶ。取り込み直後の crash によりアプリ状態に紐付かなかった原本を UUID marker から回収する。壊れた保存領域や読込失敗時には呼ばない。
- `setSensitiveMode(true)` は実資料の原本・OCR・確定項目・履歴が一つでも残る場合に維持する。合成試料しか存在しないと検証した場合だけ false にできる。

## 処理上限と中断

release の R8 最適化では Firebase `ComponentRegistrar` 実装の public 引数なしコンストラクターを consumer rule で明示保持する。初回の API 30／36 実行試験ではクラスとモデルが残っていてもコンストラクターだけが除去され、ML Kit 初期化が失敗した。これは [Google の報告・修正](https://issuetracker.google.com/issues/574078150) と一致する。成果物検査も DEX 内の定義されたコンストラクター、公開属性、引数なし prototype、コード実体を確認するよう補強した。クラス名の文字列が存在するだけでは合格しない。修正後の実読み取り結果は実行試験に記録する。

取込は 20 MiB、PDF は 50 ページ、元画像は 25,000,000 画素・各辺 12,000 以下。MIME の申告だけで判断せず magic とデコーダ結果を照合する。画像の縮小 decode と PDF の選択ページ描画は原則 4,000,000 画素に抑える。PDF は各辺 20,000 point 以下、縦横比 30 以下、描画最大辺 2,600。選んでいないページの OCR は行わない。

PDF は 1 request ごとに隔離 process を終了する。watchdog は 20 秒、呼び出し側は 23 秒で中断する。OCR 待ちは 30 秒、読取 loop は 15 秒。Android の処理 queue は 1 本で、バックグラウンド移行の epoch 更新により処理中の OCR／preview 結果を採用しない。PDF の巨大内部構造を bytes/page count だけで無害化できるとは扱わず、隔離 process と実機異常系試験を安全境界に含める。

## iOS の未対応範囲

UIDocumentPicker は、選択した provider が cloud 内容を materialize してから delegate を呼ぶ場合があり、Android の local-only 指定に相当する取得禁止保証を今回確認できていない。そこで iOS `pickDocument` を起動せず案内を返す。iOS の実資料は撮影のみ、PDF は同梱合成試料のみ。ファイル provider を選ばせた後に拒否して「未送受信」と扱う実装にはしない。

Vision／PDFKit／Keychain の Swift counterpart は署名なし Simulator でコンパイルした。署名、日本語精度、撮影、一時ファイル回収を実機で確認するまでは iOS 配布可能とはしない。PDFKit の処理は Android の隔離 Service と同等の OS 分離ではない。

## 検証とリリース条件

合成の日本語 PNG/JPEG、3 ページ PDF、暗い・傾いた・小さい文字の試料を native bundle から読み込み、実 ML Kit／Vision を通す。固定候補を返す OCR 代替は作らない。日本語本文の一致だけでなく、元ページと座標、候補の修正、再起動後の保存、削除、権限拒否、破損 PDF、上限超過、オンライン時の外向き通信を検証する。

commit `3a7dca82e7ce9a5b8d97a7d31d6444581bf0b058` の [Android CI run 48716333346](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48716333346) で release APK の生成と成果物検査が成功した。Hermes、ARM64、6 試料、日本語モデルの実体 SHA、version 0.2.0／code 3、公開署名証明書、禁止通信権限の不在、cloud／D2D backup XML の全 domain 除外、非公開 camera／隔離 PDF service を検査した。検査器と native 構造の fault-injection／静的試験は 15 件 PASS。実 OCR、通信観測、実機の成功とは別の証拠である。

署名なし iOS Simulator のコンパイル経路は `.github/workflows/parent-beta-ios-compile.yml` に追加した。対象ブランチの iOS native／workflow 変更時と手動起動で標準 GitHub hosted `macos-26`／Xcode 26.4.1 を使い、`CODE_SIGNING_ALLOWED=NO` で arm64 Simulator をビルドする。署名鍵・Apple アカウント・新しいクラウド契約を追加しない。同じ commit の [iOS CI run 48716333372](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48716333372) で Release compile の成功を確認した。実機 OCR、Keychain の動作、撮影、配布用 IPA の検証には数えない。Expo SDK 58 の公式最低 Xcode は 26.4 であり、macOS 15 の収録版では足りないため macOS 26 を選んだ。[Expo SDK 対応表](https://docs.expo.dev/versions/v58.0.0/)、[標準 hosted runner](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)、[macOS 26 arm64 image](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-arm64-Readme.md)
