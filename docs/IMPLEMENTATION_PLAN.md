# SchoolFlow 実装計画

対象は詳細設計DD-19の01〜05、P0「招待制スマホWeb版」。要件・設計原本は変更しない。実行結果と残課題は[IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md)、判断は[DECISIONS.md](DECISIONS.md)、要件別対応は[TRACEABILITY.csv](TRACEABILITY.csv)に記録する。

## P0の実装単位と判定

| 単位 | 成果物 | 次の単位へ進む確認 |
|---|---|---|
| 01 基盤と契約 | npm monorepo、Next.js/TypeScript、環境設定検証、原本契約コピー、合成fixture、lockfile | manifest/契約チェック、型検査、設定不足で明示失敗、実資料を含まないこと |
| 02 DB・認証・家庭・同意 | PostgreSQL migration、RLS、限定コマンド、Auth adapter、参加許可registry、単独owner、同意、失効 | 使い捨て実DBへ初期適用。実API/Workerロールで任意DML/昇格不可、家庭隔離、未許可sub拒否、旧session拒否、claim一回限り |
| 03 取込・原本・削除 | 認証付きstream、20MB/5画像/25MP/元PDF50ページ/選択5ページ、安全検査、選択画像、private Storage、削除queue | JPEG/PNG/PDFと異常系。未選択ページを送信しない、期限tokenだけで原本を取得できない、原本削除で確定項目を消さない |
| 04 解析・非同期 | outbox、独立Worker、Cloud Tasks/Scheduler adapter、OCR/AI adapter、利用枠と原価予約、日次制限、取消/再試行/lease | 候補0件と障害区別、二重配送、3試行上限、遅延応答、同意撤回、並列予約、予算停止、unknown費用の保持 |
| 05 画面と一連操作 | 日本語スマホWeb、根拠と確認課題、修正/選択確定、手入力、確定一覧、ICS、同意撤回、削除、利用量 | 起動、主要E2E、320/390/430px、Windowsブラウザー、lint/typecheck/build、公開ファイル/祖先コミット監査 |

各単位を独立してレビューできるmigration、サービス、試験、画面の差分に分ける。契約の静的PASS、実DBのPASS、ブラウザーE2E、実サービス接続、需要検証は別の判定とする。外部接続情報がなくても合成データ専用の明示localモードで01〜05の実装・異常系試験を進める。

TRACEABILITY.csvは原本traceability.csvのFR29件、BR36件、NFR25件、AT29件、計119行を保持する。後続段階の行も削除せず、今回の部分適用、対応ファイル、試験、未検証条件を明示する。AT-27/28は番号だけで対象外にしない。E2Eの最終実行結果はIMPLEMENTATION_STATUS.mdに集約する。

## P0実接続・実資料投入前のゲート

1. SupabaseのメールOTP、JWT/session、失効、private Storage、管理削除を専用検証プロジェクトで確認する。参加registryへ明示許可した利用者だけを登録する。
2. Google VisionとOpenAI Responsesの接続先・モデル・地域・保持/学習条件を確定し、同意文とprovider設定版を一致させる。任意資料を固定fixture解析へ切り替えない。
3. Cloud Tasks OIDC、Workerの公開制限・HTTP180秒、外部通信120秒、lease150秒、Scheduler1分、設定予算/単価・換算率を確認する。安全解析用Docker imageをビルドし、network none/read-only/資源制限を実行試験する。
4. 削除journalを通常backupと別系統へ保存し、DBとStorage双方の復旧・削除再適用・再公開防止を演習する。24時間active消去と35日backup期限の監視を設定する。
5. 実OCR品質評価を同意済み評価資料で実施する。合成fixtureの成功率を実精度と呼ばない。標準50件以上の処理時間、1家庭1,000項目、対象OS実機、アクセシビリティ、運用作業時間を測る。
6. 20家庭の需要検証は別の運営段階として実施し、実利用・継続・修正時間・原価・価格仮説を測る。今回のコード完成やGitHub pushで達成扱いにしない。

実サービスの有料契約、本番公開、mainへのmergeは今回の自動実行範囲に含めない。

## 追加工程: モバイル確認版

2026年12月10日の追加指示により、`work/schoolflow-mobile-preview` の `apps/mobile` にExpo/React Nativeの本人用確認版を追加する。P0を引き継ぎ、本人のiPhone・Androidへ入る配布buildを作成して、PC/Metro/通常DBなしの起動と再起動後の保存を確認する。P1全体の完成とは扱わない。範囲は [MOBILE_SCOPE.md](MOBILE_SCOPE.md)、準備は [MOBILE_SETUP_WINDOWS.md](MOBILE_SETUP_WINDOWS.md)、本人試験は [MOBILE_INSTALL.md](MOBILE_INSTALL.md) に分ける。

| 工程 | 成果物 | 判定 |
|---|---|---|
| M-01 本体と共有処理 | 日本語UI、サンプル選択、根拠/確認課題、訂正・選択確定、一覧/詳細、手入力、ICS | モバイル型/lint、既存domain回帰試験。実機表示とは別判定 |
| M-02 端末内デモ | SQLite adapter、schema版/移行、保存・再読込、二重操作、削除/初期化、破損案内 | 合成データだけの単体試験。P0通常家庭/利用枠へ接続しない |
| M-03 同梱と境界 | 未改変fixture、PDF全ページ事前描画、static assets、業務import graph、更新無効、source upload除外 | Android/iOSのJS・asset出力、React解決、静的境界。署名buildの成功を意味しない |
| M-04 本人向けbuild | Android署名release APK、iPhone ad hoc（既存本人用TestFlightなら別store profile）、ソースcommit/署名/導入先 | OS別にnative build、取得可能性、profileの対象端末、有効期限を確認。未設定アカウント・署名を仮値で補わない |
| M-05 実機受入 | PC停止・機内モードで起動、サンプル訂正確定、強制終了後保存、削除/reset、文字拡大/戻る/復帰 | 本人端末ごとに機種/OS/build IDと結果を記録。実機を操作できない場合は本人確認待ち |

2026-12-11時点: M-01〜03の実装・自動検査、M-04のAndroid署名APK、M-05のAndroidエミュレータ通常/130%試験が完了。M-04のiOSはExpo/Apple本人認証待ち、M-05の両OS本人実機受入は未完了。

ビルド元のソースcommitを固定してから内部配布buildを実行する。後から結果文書を更新したcommitと区別する。実行済み範囲・残る本人操作は [MOBILE_BUILD_REPORT.md](MOBILE_BUILD_REPORT.md) と [MOBILE_TEST_RESULTS.md](MOBILE_TEST_RESULTS.md) を正とする。

モバイルは合成サンプル専用で、カメラ・任意写真/ファイル選択・共有受信・liveスイッチを提供しない。実資料OCR/AI、ネイティブ認証と公開HTTPS API、家庭隔離、保護token保存、通信失敗時の扱いは後続に残す。今回の端末内デモ編集は、実サービスのオフライン編集規則を変更しない。

本人の利用可能な既存枠による内部build・本人向け導入は今回の対象に含む。新たな有料契約・プラン変更・ストア一般公開・mainへのmergeは行わない。P0のparser隔離、独立journal、backup復元公開ゲート等は実資料利用前の必須条件として維持する。

## P1への引継ぎ

| 機能群 | 実装内容 | 必須の追加試験 |
|---|---|---|
| モバイル | ExpoによるiPhone/Android本体、撮影、HEIC変換、保護キャッシュ | 両OS実機、写真/カメラ拒否、プロセス終了、オフライン24時間・失効後cache消去 |
| 家庭共有 | 家族招待/取消/承諾/退出、所有権移譲、共有範囲説明 | メール束縛24時間1回限り、同時加入、最後owner、旧URL/旧cache/遅延処理 |
| 子ども/担当 | 複数児童、年度履歴、archive、担当者、子別チェックリスト | 同家庭複合FK、兄弟別完了、archive後編集、人数上限 |
| 行動管理 | 新資料からupdate_existing、差分承認、取消/再開、重複候補、月表示、検索/絞込 | version競合、共有文書/私有下書きの重複照合範囲、履歴と外部コピー更新注意 |
| 外部受渡 | OS標準カレンダー追加画面、OS通知/アプリ内通知 | iOS保存結果、Android handed_off、unknown結果、通知直前再検査、重複抑止 |
| データ利用 | 家庭全体JSON/CSV出力、問い合わせ運用 | 所有者だけ、一貫snapshot、出力期限/削除世代、原本を含めない |

## P2への引継ぎ

家庭単位の課金、購入復元、元契約家庭の固定、返金/猶予/通知逆転、契約別枠、共有メニュー受信、ストア公開を実装する。共有受信は両OS実機で冷起動/復帰/連打/取消を試験してから有効にする。ストア審査・販売者設定・会計保持期間・監視SLOを確定し、商用公開判定を別途行う。AT-26はP2だが、AT-27/28のP0利用枠・日次試行・原価停止・削除非復活部分は今回から実行する。


## 一般保護者向け端末内テスト版の追加工程

2026-12-11の追加指示は docs/requirements/PARENT_BETA_INSTRUCTION_v1.0.md を正とする。原本119要件の削除やP0 cloud経路の置換はしない。

| 工程 | 実装・成果物 | 完了判定 |
|---|---|---|
| A 調査・追加設計 | LOCAL_OCR_DESIGN / LOCAL_DATA_PRIVACY / CALENDAR_INTEGRATION_RESEARCH・DESIGN / REQUIREMENTS_CHANGE_LOG | 公式出典・権限・費用・未対応を明記 |
| B 文字読み取り・抽出 | schoolflow-device、src/parent | 合成画像・PDFを実native OCRで処理し、不明年/曜日矛盾を保留 |
| C 保存・削除 | Keystore/Keychain暗号vault、削除journal、backup除外 | 再起動・破損・一時ファイル・原本削除・全消去・オンライン通信観測 |
| D 家族カレンダー | CalendarContract/EventKit、最小payload、権限・同意・CAS | 重複・未知結果・権限拒否・変更/削除・登録先誤りを確認。本人Google共有/両OS/LINEは実機受入 |
| E 一般保護者UI | parent-ui、手順書MD/PDF、任意アンケート | 合成資料のみの実画面を掲載し、専門操作を要求しない |
| F 試験・Android | unit/native境界/実APKエミュレータ/既存P0回帰 | 署名releaseと試験ログを照合し、実資料投入の安全ゲートを判定 |
| G iOS・Git | iOS counterpart、branch commit/push、最終報告 | Apple署名なしを仮値で補わず、unsigned compile成功と署名/実機未確認を区別。mainにmergeしない |

Google共有カレンダーが未設定のため、PARENT_CALENDAR_SETUP.md の作成・共有・承諾・両端末同期を本人が行う。アカウントのパスワード、実学校資料、児童名を開発者へ渡さない。必要な設定と実機確認だけを残し、実装可能な工程は継続する。

2026-12-11追記：A〜Eの実装、Android署名APK、API30/36の合成資料全16フロー、iOS unsigned arm64 Simulator Release compileは完了。公開に使う最終証跡の照合と配布ページのローカル確認もPASS。公開後の12ファイル・実APKダウンロード照合もPASSとして最終ビルド報告へ記録した。本人/テスターの実機、Google家族共有、LINE同期、Apple署名配布は未完了として分離する。
