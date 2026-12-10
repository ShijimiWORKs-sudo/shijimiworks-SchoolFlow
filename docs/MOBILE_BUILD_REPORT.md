# モバイル確認版ビルド報告

## 現行 Android build 2（2026-12-11）

- ソース: `d8558c638a95cc71ea2ce17f05d94cf55a03b292`。保存破損検査・削除上限・訂正値保存・原文画像の横はみ出しを修正し、SYSTEM_ALERT_WINDOWを除外。
- ビルド・最終操作試験: [run 48587051469](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48587051469)。最終判定・API30/36の全結果は [release-gate.json](validation/2026-12-11/release-gate.json) を参照。P0回帰は [run 48587051485](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48587051485) でPASS。
- package: `jp.shijimiworks.schoolflow.preview`、version `0.1.0 (2)`、74,583,212 bytes。
- APK SHA-256: `1944ad1893844206009bdb00f50be9bb251a4709267219a9665b41281ec1c1a7`。
- 同じ専用署名証明書を使用。ARM64/ARMv7/x86/x86_64、Hermes99、6素材のSHA-256一致、debuggable false。INTERNET・CAMERA・外部ストレージ・SYSTEM_ALERT_WINDOW権限なし。
- 公開先: [Android導入ページ](https://shijimiworks-sudo.github.io/shijimiworks-SchoolFlow/)。公開後のHTTPS・全ファイル照合・ブラウザーからのAPK取得は [公開後検証](validation/2026-12-11/40-published.json) でPASS。GitHubログイン・ZIP展開不要。
- ローカル成果物: `.local/mobile-builds/build2-final/SchoolFlow-preview.apk`。完成APK検査: [23-android-build.json](validation/2026-12-11/23-android-build.json)。
- レビュー・詳細ログ: [2026-12-11](validation/2026-12-11/README.md)、再現・配布手順: [MOBILE_PAGES_RELEASE.md](MOBILE_PAGES_RELEASE.md)。
- 本人の物理Android端末は未確認。合成デモ専用。iOSはbuildNumber 2のJS/asset出力までで、IPA・Apple署名・本人実機は未提供／未確認。

初回build 2（ソースebdba59、run 48579868299）はAPI30のOS共有見出し判定で停止。試験コード359f37bのrun 48584301936で両APIの操作は成功したが、最終画面レビューで原文画像の横はみ出しを発見したため、そのAPKを公開対象から外した。旧判定は [SUPERSEDED記録](validation/2026-12-11/release-gate-before-layout-fix.json)、旧APK検査は23-android-before-layout-fix.json。現在の配布対象は画像修正後の上記SHAのみ。

## 旧 build 1 の記録（配布対象は上記 build 2）

更新日: 2026-12-11（日本時間）。ビルド元ソースは `4a3a58d5e1ba74e8a2cad4322fd2571618368b87`。ソースのcommit/push後にクラウドビルドを起動し、この結果文書は別コミットで追記します。

## Android

| 項目 | 状態 |
|---|---|
| ビルド元ソース | `4a3a58d5e1ba74e8a2cad4322fd2571618368b87` |
| profile | GitHub Actions `Mobile internal preview` のrelease APK経路。EAS `preview` 相当のdemo/internal、developmentClient false |
| build ID | [48569798445 / attempt 2](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48569798445)。同一APK再検証: [48572201854](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48572201854) |
| package / version | `jp.shijimiworks.schoolflow.preview` / 0.1.0 (1) |
| 署名 | 専用内部確認用証明書。秘密鍵はGitHub SecretsとGit除外のローカルbackup。公開証明書SHA256 `bea92b17b199504f27f25a1f7772bafbad33acbae24ecb1aa546b0f6a34a869c` |
| 成果物 / 取得URL | [検証済みAPKのZIPを取得](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48574022335/artifacts/16417059411)。中の `SchoolFlow-preview.apk` を開く。GitHubログイン必要 |
| 導入 | [導入手順](MOBILE_INSTALL.md)。APKを本人Androidで開き、対象ブラウザのインストール許可を与える |
| 期限 | 取得期限は2027-01-09 23:57 JST（Actions artifact）。APK自体はartifact期限では停止しない。証明書有効期限2056-12-10、継続更新には同じ署名鍵を使う |
| 実機 | 本人Androidへのインストール・起動・機内モード再起動は未確認 |

Windowsからの代替クラウド経路は `apps/mobile` で `npx eas-cli@28.2.0 build --platform android --profile preview`。正しいExpoプロジェクト登録と同一のAndroid署名鍵の取込が必要です。

## iPhone

| 項目 | 状態 |
|---|---|
| ビルド元ソース | `4a3a58d5e1ba74e8a2cad4322fd2571618368b87`。iOS JS/asset出力とnative署名は別工程 |
| profile | EAS `preview`: internal、developmentClient false、simulator false、demo |
| build ID / IPA | 未発行 |
| bundleIdentifier / version | `jp.shijimiworks.schoolflow.preview` / 0.1.0 (1) |
| 署名・配布 | 本人登録iPhone向けad hocを予定。Apple資格、UDIDを含む実provisioning、署名証明書は未確認 |
| 取得URL / 導入URL | 未発行。インストール可能とは判定していない |
| 期限 | 実profile・証明書発行後に確定。期限前にprofileを更新し再ビルド/再署名 |
| 実機 | 本人iPhoneへのインストール・機内モード起動・保存再読込は未実施 |

Expo CLIは未ログインで、実projectIdや利用枠を確認できていません。仮IDを設定していません。本人操作の「未完了・理由・画面・コマンド・成功表示・再開工程」は [MOBILE_INSTALL.md](MOBILE_INSTALL.md) と [MOBILE_SETUP_WINDOWS.md](MOBILE_SETUP_WINDOWS.md) に記載しました。パスワード、token、秘密鍵、完全なUDIDをチャットやGitへ掲載しないでください。

既存の本人用TestFlight資格がある場合だけ `testflight`（store、developmentClient false）を使います。ad hoc IPAはTestFlightへ送信しません。新規有料契約・ストア一般公開は行っていません。

APK SHA256: `2445b7081d92b2330c5025ae03babc4566eb5438cbce91fb1296eaad67d33e32`、74,582,052 bytes。ARM64/ARMv7/x86/x86_64。署名・release manifest・Hermes99・6素材SHA256の検査はPASS。初回検査はSDKの `V2 Signer` 出力表記に未対応で失敗しましたが、検査コード `8a999e1` で同じAPKを再検証しています。APKの再生成・再署名はしていません。実行コードは `f188628` と同一です。

最終検証は [run 48574022335](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48574022335)（検査/操作コード `d03411a`）で全工程PASS。Android 16/API36・Pixel 6エミュレータ、通常/130%の両方で機内モードの起動・訂正確定・force-stop後の保持・復帰/戻る・PNG/ICS共有・削除・初期化を確認しました。[画面記録・JUnit](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48574022335/artifacts/16420011526)。本人実機の機種/OSと結果は未記録です。

ローカルAPK: `.local/mobile-builds/verified/SchoolFlow-preview.apk`。ダウンロード後のSHA256も上記と一致。結果文書の最終コミットはこの文書のGit履歴と最終回答に記録し、APKソース4a3a58dとは区別します。
