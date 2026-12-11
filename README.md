# SchoolFlow

学校からのお知らせを取り込み、根拠を見ながら本人が修正・確認し、家庭の予定・対応事項へ整理するSchoolFlowです。

## 保護者向けAndroidテスト版

`work/schoolflow-parent-beta` で、端末内の撮影・画像/PDF取込、日本語ML Kitによる文字認識、端末内解析、暗号化保存、確認済み予定のOSカレンダー登録を実装しています。P0のクラウド経路から独立し、資料を外部OCR/AIへ送信しません。Android v0.2.0 / build 3の署名付きAPKは開発PCなしで起動できます。

[Androidダウンロード](https://shijimiworks-sudo.github.io/shijimiworks-SchoolFlow/parent-beta/) / [ビルド・配布判定](docs/PARENT_BETA_BUILD_REPORT.md)、[試験結果とログ](docs/PARENT_BETA_TEST_RESULTS.md)、[保護者向け手順書](docs/PARENT_TEST_GUIDE.md)、[共有カレンダーの準備](docs/PARENT_CALENDAR_SETUP.md)、[アンケート](docs/PARENT_TEST_QUESTIONNAIRE.md)を参照してください。実機の機種/OS、Google家族共有、LINE反映は未確認です。iOSは署名なしコンパイル成功、署名済み配布は未実施です。

## 既存P0・合成資料専用の確認版

以下は招待制スマホWeb P0（DD-19の01〜05）と前工程の合成資料専用モバイル版の説明です。

`work/schoolflow-mobile-preview` では、P0を引き継ぐExpoの**合成サンプル専用モバイル確認版**を `apps/mobile` に追加しています。端末内デモはP0のAPI/DBに接続しません。Android・iPhoneの成果物と未完了条件は [モバイルビルド報告](docs/MOBILE_BUILD_REPORT.md)、本人の導入は [モバイル導入手順](docs/MOBILE_INSTALL.md) を参照してください。

**P0・旧確認版で現在確認できるのは、合成資料を使うローカル経路です。実サービスとの接続、実OCR精度、20家庭の需要検証は未実施です。** ローカル解析は同梱fixtureのSHA-256一致を必須とし、任意資料を解析したように固定結果を返しません。

Android確認版 build 2は [導入ページ](https://shijimiworks-sudo.github.io/shijimiworks-SchoolFlow/) からAPKを取得します。[コードレビューと検証ログ](docs/validation/2026-12-11/REVIEW.md)、[公開手順・検証範囲](docs/MOBILE_PAGES_RELEASE.md) を保存しています。本人の物理端末は未確認です。

## Windowsで動かす

Node.js 24、npm、Python 3.12以降を用意します。以下は実装ルートで実行します。

```powershell
Set-Location -LiteralPath 'C:\制作データ\25_SchoolFlow\schoolflow'
npm.cmd ci
npm.cmd run setup:local
npm.cmd run db:start
```

DB用ウィンドウを開いたまま、別のPowerShellで実行します。

```powershell
Set-Location -LiteralPath 'C:\制作データ\25_SchoolFlow\schoolflow'
npm.cmd run db:migrate
npm.cmd run dev
```

`http://127.0.0.1:3000` を開き、ローカル検証表示、利用説明への同意、「検証アカウントAで入る」を確認してください。資料取込画面から付属PNG／JPEG／3ページPDFを取得できます。

詳しい依存関係、停止、試験、問題の確認は [SETUP_WINDOWS.md](docs/SETUP_WINDOWS.md) に記載しています。

## 構成

| 配置 | 責務 |
|---|---|
| apps/web | Next.js、TypeScript、日本語UI、同一オリジンBFF入口 |
| apps/mobile | Expo/React Native、同梱合成資料、端末内デモ保存、ICS共有 |
| services/api | 認証、CSRF、契約検証、限定DBコマンド、非公開stream |
| services/worker | 非同期処理、OCR/AI交換adapter、Tasks、削除/保持期限 |
| packages/domain / contracts | 日付・ICS・設定、設計契約の未改変コピー |
| supabase/migrations | PostgreSQL、RLS、限定業務関数、利用枠・原価 |
| tests | 合成fixture、単体・実DB・HTTP・ブラウザー試験 |

ブラウザーは業務テーブルへ直接書き込みません。API／WorkerのDBロールには任意DMLや管理ロールを許可していません。確定前の候補は一覧やICSに出しません。原本だけの削除では確定項目を残します。

## 文書

- [実装状況・検証結果](docs/IMPLEMENTATION_STATUS.md)
- [実装計画とP1／P2](docs/IMPLEMENTATION_PLAN.md)
- [設計判断](docs/DECISIONS.md)
- [要件・試験対応表](docs/TRACEABILITY.csv)
- [実接続・削除・原価・復旧](docs/OPERATIONS.md)
- [設計原本と採用版](docs/SOURCES.md)

外部サービスの設定、地域・保持条件、同意、隔離decoder、削除・復旧の確認が終わるまで実資料を投入しないでください。本番公開、課金契約、mainへのマージは行っていません。
