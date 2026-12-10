# モバイル確認版の試験結果

確認日: 2026-12-10〜11（日本時間）。合成資料だけを使用し、通常P0家庭・利用枠には接続していません。

2026-12-11のbuild 2公開前レビュー・再現ログ・全試験ログは [validation/2026-12-11](validation/2026-12-11/REVIEW.md) に保存。現在のAPK SHA・ネイティブ試験判定は [release-gate.json](validation/2026-12-11/release-gate.json) を正とします。下部のbuild 1試行記録は履歴として残しています。

| 範囲 | 結果 |
|---|---|
| root / mobile TypeScript、ESLint | PASS |
| モバイル単体・永続化adapter・入力境界・合成資料 | 27/27 PASS。破損・操作上限・原文と訂正の分離を追加 |
| 既存P0単体（日付/ICS、取込、Worker） | 30/30 PASS |
| 既存P0 DB回帰試験 | 20/20 PASS。隔離した使い捨てDBで実行 |
| 既存P0 API回帰試験 | 8/8 PASS。隔離した使い捨てDBで実行 |
| 既存P0 E2E回帰試験 | 3/3 PASS。隔離した使い捨てDBで実行 |
| APK検査器の試験 | 6/6 PASS。APK実物の検証とは別 |
| 既存Next.js production build・契約 | PASS |
| Expo SDK互換 `expo install --check` | PASS |
| Expo Doctor | 19/20。Web React 19.3.1 / mobile 19.3.0の重複警告1件。Metroでmobile側へ固定 |
| Android / iOS JS・asset出力 | PASS。最新ソース18件一致、各6素材SHA256一致、Hermes bytecode 99、各React 19.3.0単一copy・renderer版一致 |
| Android署名済みrelease APK | build 2 / ソースd8558c6、署名・6素材・権限PASS。23-android-build.json |
| Androidエミュレータ機内モード試験 | build 2のAPI30/36・通常/130%・追加JPEG/PDF/手入力の結果はrelease-gate.jsonとAPI別JUnitを参照。本人端末の合格とは区別 |
| Pages導入ページ | 320/390/768/1280px、サブパス、案内、コンソール・ネットワーク、実APKダウンロードSHA256一致PASS |
| iOS native / ad hoc署名 | EAS非対話ビルドを試行したが、Expo認証不足で開始前に停止。build ID・IPAなし。Apple資格・端末登録・署名は未確認 |
| 本人Android / iPhone実機 | 両OS未実施。機種・OS・build ID・結果は本人確認後に追記 |

ビルド試行の記録（この文書の更新時点）:

| 対象 | ビルド元ソース | 実行・結果 |
|---|---|---|
| Android 初回 | `165d5f3` | [Actions run 48490927033](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48490927033)。setup-androidの古いtoolsによって失敗 |
| Android 修正後 | `d932932` | [Actions run 48491152231](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48491152231)。PNG/JPEGの同名drawable衝突で失敗。配布側JPEG名を変更し、原本bytesを保持して修正 |
| iOS EAS非対話試行 | `165d5f3` | `An Expo user account is required to proceed.` により停止。EAS build IDは発行されず、IPAも生成されていない |

P0のDB/API/E2E回帰は通常のA/B家庭や利用枠を変更せず、隔離した使い捨てDBで実行しました。Android/iOSの最新JS・asset出力では、それぞれ現在のアプリソース18件、同梱6素材、単一のReact解決先とrenderer版の一致を確認しています。この出力検証は上記のnativeビルド試行と別です。

保存、再読込、二重操作、書込失敗、schema移行、破損/将来版の保全、明示初期化、削除後の再送による復活防止、選択候補だけの確定、実在日付、原文根拠、Node BufferなしのICSを自動試験しました。画面の文字拡大・OS共有・バックグラウンド復帰・PC停止後の起動は、実際に実行した範囲を後段の結果で区別します。

PDFページのbyte単位再描画試験1件はWindows専用です。非埋込フォントのOS差による結果を混同しないため、Linuxでは理由付きskipとし、配布済み素材のSHA256・原文・ページ対応検査は全OSで実行します。

業務ソースの依存グラフ、live/任意入力/通信経路の不在、Expo設定、EASアップロード除外を静的検査しました。静的検査はOS全体の通信監査ではありません。APKでは署名・権限・embedded Hermes・合成6素材のハッシュを別途検査します。

依存監査はhigh/critical 0、moderate 3（Expo→fingerprint→minimatchの同一依存経路）です。推奨修正がExpo 52への破壊的変更となるため適用していません。ビルド用依存の既知警告として残し、更新時に再確認します。wsは互換8.23.2へ固定しました。

本人が行う最重要の機内モード受入手順・記録欄は [MOBILE_INSTALL.md](MOBILE_INSTALL.md)、成果物とビルド元コミットは [MOBILE_BUILD_REPORT.md](MOBILE_BUILD_REPORT.md) を参照してください。今回の結果はP1全体・実AI精度・20家庭需要の達成を意味しません。

## 生成済みAPKでのネイティブ結果

ビルド元は `4a3a58d5e1ba74e8a2cad4322fd2571618368b87`、[build run](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48569798445) attempt2。[再検証と操作試験](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48572201854)で同じAPKを使用し、署名検査PASS、通常文字サイズのMaestro一連試験PASS（164.878秒）を確認。PNG原本のOS共有、訂正・選択確定、force-stop後の保持、バックグラウンド復帰、Android戻る、ICS共有と引渡し表示、項目削除と再起動、明示初期化と再起動後の空データまで成功しました。API/Metro/PostgreSQLはCI端末に起動せず、機内モードをassertしWi-Fi/dataも無効化しています。

初回130%試験は自動入力がタイトル末尾の「提出」を残したため厳密な文字列比較で失敗。スクリーンショットでは拡大表示と保存結果保持を確認しました。自動操作のタップ位置を末尾へ修正し、同一APKで再試験し、全工程PASSしました。通常試験の結果を130%や本人実機へ転記しません。

## 最終再試験

[run 48574022335](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48574022335) は全工程PASS。通常文字サイズ2分23秒、130%文字サイズ2分28秒で双方の一連試験が成功しました。初回130%の失敗はMaestroのbackspaceがカーソルより後ろを消さない操作上の問題で、末尾タップと入力直後の厳密比較を追加しました。APKは変更していません。共有はOS chooserと引渡し案内まで、カレンダー側への保存結果は未確認です。本人両OS実機、iOS native動作は未確認。
