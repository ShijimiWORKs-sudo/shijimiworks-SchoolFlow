# 設計・採用版の記録

2026年12月10日（日本時間）に確認しました。

| 区分 | 実際の場所 |
|---|---|
| 基準フォルダ | C:\制作データ\25_SchoolFlow |
| ZIP | このフォルダでは見つからず、展開済み資料を使用 |
| 設計原本ルート | C:\制作データ\25_SchoolFlow\SchoolFlow_Design_v1.0 |
| Git管理ルート・アプリルート | C:\制作データ\25_SchoolFlow\schoolflow |
| remote | https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow |
| branch | work/schoolflow-p0 |

開始時、適用される既存AGENTS.md、Git管理、未コミットの既存コードはありませんでした。GitHubのrefsも空でした。独立した新規Git管理を実装先に作り、旧24_GAMEフォルダ・旧game002リポジトリには変更を行っていません。

原本manifestの28ファイルをSHA-256照合し、全件一致しました。原本は未改変です。`packages/contracts/design` は実行に必要なMarkdown・contracts・図・traceabilityの未改変コピーです。PDF/DOCXを含む全パッケージではありません。`source-manifest.sha256` は原本パッケージの照合記録で、コピー部分の完全manifestとは区別します。

基準要件SHA-256: `fac2a4c971fc02f085290f455ef841b1aa9fc3954ebdb97afeeec5d33ae492d3`。

## 採用版

| 要素 | 版 |
|---|---|
| Node.js / npm / Python | 24.21.0 / 11.19.0 / 3.12.0 |
| Next.js / React | 16.5.1 / 19.3.1 |
| TypeScript | 6.0.3 |
| PostgreSQL（Windows native） | 17.12（embedded-postgres 17.12.0-beta.19） |
| pg / Supabase JS | 8.23.1 / 2.120.0 |
| OpenAI / google-auth-library | 7.72.0 / 11.4.0 |
| sharp / PDF.js | 0.35.6 / 6.5.438 |
| Playwright | 1.65.2 |

全依存関係はpackage-lock.jsonを正とします。外部モデルや単価は固定値を推測せず設定に分離しています。

## 参照した公式資料

- [Next.js Installation](https://nextjs.org/docs/app/getting-started/installation)、インストール版の `node_modules/next/dist/docs/app/getting-started/route-handlers.md` とWeb担当が参照した同版のlayout/server-client/CSS資料。
- [Supabase server-side advanced guide](https://supabase.com/docs/guides/auth/server-side/advanced-guide)、[sessions](https://supabase.com/docs/guides/auth/sessions)、[getUser](https://supabase.com/docs/reference/javascript/auth-getuser)。JWT署名だけで終了sessionを判定しません。
- [Supabase Storage Delete](https://supabase.com/docs/guides/storage/management/delete-objects)、導入版SDKのStorage API実装。
- [Cloud TasksからCloud Run](https://cloud.google.com/run/docs/triggering/using-tasks)、[Vision full text](https://cloud.google.com/vision/docs/fulltext-annotations)。
- [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs)、[Data controls](https://developers.openai.com/api/docs/guides/your-data)。store=falseを事業者の全保持なしとは扱いません。
- [RFC5545](https://www.rfc-editor.org/rfc/rfc5545.html)、[PostgreSQL RLS](https://www.postgresql.org/docs/17/ddl-rowsecurity.html)。
- [PostgreSQL pg_ctl](https://www.postgresql.org/docs/17/app-pg-ctl.html)、[Windows restricted token実装](https://github.com/postgres/postgres/blob/master/src/common/restricted_token.c)。Windows管理者権限のCIでも直接postgres.exeを起動せず、pg_ctlの制限tokenと待機処理を利用する。

Next.js起動が生成したapps/web/AGENTS.mdを読み、同梱ドキュメントに従っています。既存プロジェクトへのフレームワーク置換やストア公開は行っていません。
