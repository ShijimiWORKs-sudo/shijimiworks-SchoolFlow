# 保護者向け端末内テスト版 ビルド報告

更新日：2026-12-11。初回署名APKの実行試験でOCR初期化不良を検出し、修正版を生成中。実資料テスターへの配布開始前。

| 項目 | 内容 |
|---|---|
| ブランチ | work/schoolflow-parent-beta |
| Android package | jp.shijimiworks.schoolflow.preview |
| バージョン | 0.2.0 / versionCode 3 |
| 対応ABI | arm64-v8a / x86_64（64bit Android） |
| 実行 | standalone release。Metro/PC/通常DB/APIに依存しない |
| OCR | 日本語ML Kit 16.0.1をnative APKに同梱 |
| 保存 | アプリ専用領域・AES-GCM・Android Keystore、backup/端末移行除外 |
| 共有 | 本人が選んだ端末の書込可能カレンダー。最小payloadと別途同意 |
| iPhone | Vision/PDFKit/EventKit/Keychainソースあり。署名なしSimulator Releaseコンパイル成功。署名ビルド/本人実機は未確認 |

## ビルド履歴

- checkpoint `5189671`：native module導入。GitHub Actions run `48710776299` は最低OS設定の不整合で失敗。一般配布していない。
- checkpoint `6ce7548`：保護者UI・原文確認・保存・カレンダー確認を接続。run `48712267240` でnative compile/assembleRelease成功。後続shell引数の改行不具合でAPK回収が失敗し、手順を修正した。

最終APKの取得先・SHA256・署名・対象コミット・エミュレータ試験は完成後にここへ追記する。既存GitHub Pagesの合成資料専用APKを、今回の実資料対応APKと案内しない。

## 家族共有を始める前の本人操作

AndroidとiPhoneは用意済み、共有カレンダーは未設定。[Google共有カレンダーの準備手順](PARENT_CALENDAR_SETUP.md) に沿って家族用カレンダーを作り、相手に予定変更権限を付け、招待承諾・両端末同期を確認する。それぞれのLINEで外部カレンダー表示を設定する。LINEトークルームの共有カレンダーへの直接登録ではない。

## 成果物と検証

[保護者向け手順書](PARENT_TEST_GUIDE.md)、[アンケート](PARENT_TEST_QUESTIONNAIRE.md)、[開発者試験結果](PARENT_BETA_TEST_RESULTS.md)、[個人情報保護](LOCAL_DATA_PRIVACY.md)、[OCR設計](LOCAL_OCR_DESIGN.md)、[カレンダー調査](CALENDAR_INTEGRATION_RESEARCH.md)、[カレンダー設計](CALENDAR_INTEGRATION_DESIGN.md)を参照。実資料・児童名・学校名を開発者へ提出する必要はない。

新規有料契約、ストア一般公開、mainへのmergeは行わない。検証ログを保存した後に作業ブランチへcommit/pushする。

- checkpoint `4651256`：Android run `48714096022` はAPK生成成功後、最適化されたXMLパスを検査器が解決できず停止。モデル・権限等の先行検査は成功したが、総合PASS/配布可能とは扱わない。resource tableから実パスを解決して全設定を検査するよう修正した。iOS run `48714096094` はSwiftのCFDictionary明示変換不足で停止し、型変換を修正した。

## 初回の候補APK（実行試験で不合格・配布しない）

Android build run [48716333346](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48716333346) は成功。ビルド元は `3a7dca82e7ce9a5b8d97a7d31d6444581bf0b058`。

- ファイル：SchoolFlow-parent-beta.apk
- サイズ：69,272,594 bytes（約69.3 MB）
- SHA256：`99693292afde9596550cafa8e3f48d43f3fcc69c88fbf43f239de2b6e2a33a3b`
- 署名証明書SHA256：`bea92b17b199504f27f25a1f7772bafbad33acbae24ecb1aa546b0f6a34a869c`
- 検証：同梱Hermes、2ABI、6合成試料、5日本語モデル部品、通信権限不在、バックアップ両方式除外、非公開Camera/隔離PDF、署名がPASS。
- ダウンロード後のローカルSHA256も一致。検証JSONは [apk-verification.json](test-logs/parent-beta/apk-verification.json)。これは実行試験の代用ではない。

## iOSのコンパイル証拠

[iOS compile run 48716333372](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48716333372) で同コミットのRelease arm64 Simulatorコンパイルが成功。Xcode 26.4.1 / build 17E202。Apple署名資格を利用せず、iPhone用IPAは作成・配布していない。実機撮影・日本語OCR・鍵庫・OSカレンダーの実行結果とは区別する。

## 実行試験後の修正

API30/36の両環境で、ML Kitの初期化に必要なconstructorがR8最適化で削除されたことを確認。consumer rulesの明示保持と、完成APKのDEXにpublic引数なしconstructorの実体があることを確認する検査を追加した。旧APKは新検査で拒否される。

`b3832f8` のビルドは、追加UIレビュー修正を含む `cb1b873` を優先するため途中停止した。`cb1b873` のbuild run `48719796415` を最終候補として検査する。
