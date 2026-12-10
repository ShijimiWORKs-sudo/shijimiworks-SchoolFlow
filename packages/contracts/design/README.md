# SchoolFlow 設計一式 v1.0

作成日：2026年12月10日（日本時間）

SchoolFlow 要件定義書 v1.0 を基に、個人開発＋Codexで実装を進めるための基本設計・詳細設計・機械可読契約をまとめたパッケージです。P0の需要検証、P1のモバイル限定ベータ、P2の商用初期版を段階的に実装します。

## 読む順番

1. **基本設計書**で、提供段階、画面12種類、構成、共有・原本・通知の扱いを確認します。
2. **詳細設計書**で、DB・API・トランザクション・異常系・課金・削除・試験を確認します。
3. **contracts**を実装の型・制約・入出力の基準にします。
4. **traceability.csv**で、対象の要件と設計節・API・DB・受入試験を対応付けます。
5. 詳細設計DD-19の順に、小さい実装単位と該当試験を完了させます。

## 同梱内容

| ファイル | 内容 |
| --- | --- |
| SchoolFlow_Basic_Design_v1.0.pdf | 閲覧用基本設計、30ページ、PDFしおり付き |
| SchoolFlow_Basic_Design_v1.0.docx | 編集用基本設計。ネイティブ見出し・表・リンク・図 |
| SchoolFlow_Basic_Design_v1.0.md | Codexへ渡す基本設計 |
| SchoolFlow_Detailed_Design_v1.0.pdf | 閲覧用詳細設計、48ページ、PDFしおり付き |
| SchoolFlow_Detailed_Design_v1.0.docx | 編集用詳細設計 |
| SchoolFlow_Detailed_Design_v1.0.md | Codexへ渡す詳細設計 |
| contracts/schema.sql | 37表、型、参照、制約、索引、RLSの参考DDL |
| contracts/openapi.yaml | 67パス・81操作・45スキーマのOpenAPI 3.1契約 |
| contracts/extraction.schema.json | AI候補のcanonical JSON Schema 2020-12 |
| contracts/examples.json | 合成の正常5例・異常3例と意味検証用ケース |
| contracts/validate_contracts.py | ネット接続・DB実行をしない静的整合チェック |
| traceability.csv | FR29・BR36・NFR25・SC12・AT29、全131行の対応表。UTF-8 BOM付き |
| assets | システム構成・画面遷移・主要データ関係・ジョブ状態のPNG/SVG/DOT |
| baseline/SchoolFlow_Requirements_v1.0.md | 今回の基準にした未改変の要件定義 |
| VALIDATION.md / validation.json | 検証範囲・結果・未実施の試験 |
| manifest.sha256 | パッケージ内のファイル照合用ハッシュ |

MDを単独で移動すると相対参照の図が表示できなくなる場合があります。Codexにはフォルダ構造ごと渡し、PDFとWordは単独閲覧に使ってください。

## 設計の中心

最初のP0は招待制スマホWebです。資料取込、選択ページだけのOCR/AI、根拠付き候補、本人の訂正・確定、一覧、ICS、削除、有限の利用枠を先に実装します。P1でiOS/Android、複数児童・家族・担当・チェックリスト・通知、P2で課金・復元・商用運用を追加します。

AI候補と確定項目、月間利用枠と実際の外部費用、学校の支払予定とアプリ利用料金を別のデータとして管理します。候補の確定前は家族一覧・通知・カレンダーへ出さず、新規登録と既存項目の訂正を区別します。原本の削除は、確定した項目の削除と連動させません。

基盤の採用案は、Next.js／Expo・React Native、TypeScript、Supabase、Cloud RunのAPIとWorker、Cloud Tasks、Schedulerです。OCRはGoogle Cloud Vision、構造化はOpenAI Responsesのアダプターを初期候補とし、モデル・地域・契約・精度・原価を確認して有効にします。商用環境を作成・契約したことは意味しません。

## Codexに渡す作業指示の例

> このフォルダのSchoolFlow要件定義・基本設計・詳細設計・contractsを基準に、P0を段階的に実装してください。まず既存コードと実行環境を確認し、実装単位01〜05をレビュー可能な差分へ分けてください。型とDBの権限境界を先に作り、資料取込→AI候補→本人確認→確定一覧→ICSまでを通してください。実資料は開発入力へ使わず、合成のexamplesを使ってください。各単位で関連するAT、家庭隔離、削除後の非復活、二重登録・二重消費防止を検証し、未達条件を記録してください。APIとDBの型が違う場合は要件に戻って解消し、UIだけを先に動かして完了扱いにしないでください。

## 参考DDLの実装上の注意

schema.sqlは本番へ適用済みのmigrationではありません。Supabaseのauth schemaと、使用するPostgreSQL版に合わせた検証が必要です。業務用書込ルーチンは詳細設計のトランザクション手順を実装する工程として残してあり、sf_api／sf_workerに任意DMLを許可する設計ではありません。

実装時は使い捨てDBへ適用し、RLS・現在の所属・同時実行・owner・lease・枠の予約・削除・復旧の試験を先に通します。user IDやhousehold IDをクライアントが送っただけで信用しないこと、service/adminキーをWeb・アプリへ含めないことを維持してください。

## 外部設定を固定する時点

実資料を受け付ける前に、OCR/AIの実契約と保持条件、private Storage、削除・復旧を確認します。P1着手時にSDK・最低OS・実機を固定し、通知・OSカレンダーを試験します。P2前にSKU、課金Sandbox、会計記録保持、予算、実測原価、需要・品質の公開条件を確認します。

月780円・年6,800円、無料10文書/50ページ、有料100文書/300ページは原要件の仮説を維持しています。今回のファイル整合チェックは、性能や精度や収益性を実証したものではありません。

## 基準要件の照合

基準ファイルのSHA-256：

`fac2a4c971fc02f085290f455ef841b1aa9fc3954ebdb97afeeec5d33ae492d3`

保存版0の現行内容を確認して使用し、要件定義の本文は変更していません。設計の追加具体化と未固定の外部設定は基本設計BD-14、詳細設計DD-17／20に記載しました。

## 静的チェックの再実行

Python 3.10以降、PyYAML、jsonschemaが使える環境で、パッケージのルートから次を実行します。

```bash
python contracts/validate_contracts.py
```

このスクリプトは読取専用です。APIのローカル参照、スキーマと合成例、SQL参照の構造、要件対応、図の存在を点検します。OpenAPI全仕様の専用validator、PostgreSQL構文実行、実サービスの結合、実機試験の代わりにはなりません。
