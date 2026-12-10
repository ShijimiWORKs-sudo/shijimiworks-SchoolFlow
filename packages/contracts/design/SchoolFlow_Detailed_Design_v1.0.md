# SchoolFlow 詳細設計書 v1.0

作成日：2026年12月10日（日本時間）  
対象：個人開発＋Codex、保護者向けSchoolFlow、P0／P1／P2  
基準：SchoolFlow 要件定義書 v1.0、基本設計書 v1.0  
文書状態：実装開始用の設計基準。実装・環境構築・ストア公開は本作業の対象外。

## DD-01. 本書と契約ファイルの読み方

本書は、基本設計で定めた画面と構成を、DBの更新順序、APIの入出力、処理の境界、エラー、試験へ具体化する。文章だけでは型や制約が曖昧になる箇所は、同梱の機械可読ファイルを正本として参照する。

| ファイル | 用途 |
| --- | --- |
| contracts/schema.sql | PostgreSQLのテーブル、型、参照、制約、索引、読取RLSの参考DDL |
| contracts/openapi.yaml | OpenAPI 3.1形式の業務API、入出力、権限、提供段階 |
| contracts/extraction.schema.json | OCRから得る行動候補のJSON Schema。AIを信頼境界の内側へ入れない |
| contracts/examples.json | 合成資料による抽出・確定・競合等の例。実際の児童情報を含めない |
| traceability.csv | 全FR・BR・NFR・SC・ATと基本設計・詳細設計・契約・試験の対応 |
| README.md | 実装の読み順、原要件の照合情報、今回の検証範囲 |

schema.sqlは設計用DDLであり、完成した業務アプリケーションや実行済みmigrationではない。特に書込用の業務コマンドは本書の手順を実装し、権限試験後に限定的なEXECUTEを許可する。任意SQLや汎用更新APIを実装してその代わりにしてはならない。

原要件のSHA-256は `fac2a4c971fc02f085290f455ef841b1aa9fc3954ebdb97afeeec5d33ae492d3`。原要件は変更していない。追加の具体化は基本設計BD-14と本書の設定表に明記する。

## DD-02. 共通規約とドメイン型

### 2.1 入出力とデータ型

| 項目 | 規約 |
| --- | --- |
| ID | UUID。家庭IDをクライアントが送っても所属の根拠にしない |
| JSON | UTF-8、snake_case、未知の入力フィールドは拒否。制御文字やHTMLを実行しない |
| 時刻 | RFC3339のUTC。日付だけはYYYY-MM-DD、DATEとして保持 |
| 表示基準 | Asia/Tokyo。初期版は家庭のタイムゾーン変更を提供しない |
| 版 | 正整数version。更新のIf-Matchは取得済み版を二重引用符で囲む |
| 件数 | カーソル式、既定50件・最大100件。日時とIDの組で順序を固定 |
| 金額 | JPY整数、未記載はnull。AI由来の銀行口座番号は保存対象外 |
| 文字数 | Unicodeコードポイントで計測。タイトル120、説明2000、根拠500文字 |
| ファイル | 1取込20,000,000bytes以下。元PDF50ページ以下、選択1〜5ページ、画像25MP/枚以下 |
| 機密表示 | エラーには相関IDと利用者向け理由だけ。トークン、SQL、原文、プロンプトを出さない |

APIの成功はdataとmeta、失敗はerrorと相関情報で返す。実際の構造はOpenAPIに従う。個人情報を含む応答はCache-Control: private, no-storeとし、ブラウザーや共有CDNの汎用キャッシュへ保存しない。

### 2.2 項目の型と日付

eventは開始日または開始日時を持つ。終了日は不明ならnullを許可し、終了を入力した場合だけ開始以降であることを検証する。外部出力時に必要な終了が不足していれば利用者へ入力または終日扱いの選択を求める。

task／paymentはdue_dateと任意のdue_time、materialはrequired_onと任意のprepare_onを使う。materialの表示・確認通知の基準日はprepare_onがあればそれを使い、なければrequired_onを使う。両方を別の事実として表示し、AIが準備日を創作しない。準備日が必要日より後なら確認課題にする。

date_mode=unknownでは日付・日時値を空にし、日付未定を明示承認したことを保存する。date_mode=dateとdatetimeに別の形式の値を混在させない。scope=childrenなら同じ家庭の子どもを1名以上指定し、household／unassignedでは児童配列を空にする。unassignedは対象未定の承認を要求する。

状態はopen／in_progress／done／cancelled。期限超過は、未完了状態かつ基準日が家庭の今日より前、または明示期限時刻を過ぎた場合に算出する。日付のみの期限を当日の途中から超過扱いにしない。eventは当日が過ぎてもdoneへ自動変更しない。

### 2.3 更新と冪等性

変更要求は認証・現権限を確認してからIdempotency-Keyを照合する。再送時も権限確認を省略しない。キーのスコープはactor、operation、keyとし、正規化した本文ハッシュを保存する。同じキー・同じ内容は既存結果を返し、同じキー・異なる内容は409。保存済み応答には原文や署名URLを入れず、対象IDから現権限で再構築する。

If-Matchなしは428、古い版は412、同じ業務要求の不整合は409とする。更新はWHERE id=対象 AND version=期待値の条件付きで行い、1行も更新できなければ競合として全体を戻す。チェックリスト等の子データ変更も親項目versionを進める。

短期のAPI再送台帳だけに二重防止を依存させない。client_document_key、client_item_key、候補の出力単位キー、元の課金取引IDなど、業務上の一意性もDBで持つ。候補生存中はconfirmed_variantsに確定済みのキーを追記し、項目削除後の再確定も拒否する。候補削除後は旧candidateの操作を404とし、再作成経路が消えた最小台帳を無期限には保持しない。

## DD-03. 物理データ設計

本節は要件定義 v1.0 の第9〜12章、BR-05・17〜20・26・28〜36、NFR-04〜14を具体化する設計案である。完全なカラム、型、PK/FK、UNIQUE、CHECK、索引、参照用RLSは `contracts/schema.sql` に記載した。37表を採用する。DDLは設計資料であり、本番適用済みのマイグレーションではない。業務コマンドの実装、実DBでの実行・並行性・認可試験は実装工程に残る。

### 1. 物理データ構造

| 領域 | テーブル | 主な責務 |
|---|---|---|
| 利用者・家庭 | profiles / households / household_memberships | Auth参照、家庭の唯一のowner、所属、失効世代 |
| 招待・移譲 | household_invites / ownership_transfers | 24時間・メール拘束・一回使用の招待、受領者同意を伴う移譲 |
| 子ども | child_profiles / child_enrollments | 子ども表示属性、年度・学校・学年・組の履歴 |
| 資料 | documents / document_pages | 非公開取込、選択ページ、OCR、保存期限、削除世代 |
| 抽出 | extraction_jobs / extraction_candidates | 実行世代、lease、AI元出力と人手編集下書き |
| 確定情報 | action_items / item_children / item_checklist_entries | 4種別共通の確定項目、対象児、個別準備チェック |
| 根拠・履歴 | item_evidence / item_revisions | 最小抜粋、元ページ、90日間の変更履歴 |
| 外部出力 | calendar_exports | 安定UID、出力時snapshot、項目版、OS受渡結果 |
| 家庭出力・問い合わせ | data_exports / support_requests | 24時間のJSON/CSV生成状態、専用の問い合わせ本文保管 |
| 通知 | devices / notification_preferences / notifications / notification_deliveries | 端末、通知対象設定、アプリ内通知、端末別配送 |
| 課金 | subscriptions / billing_events | 元契約の固定家庭、検証済み権利、Webhook重複排除 |
| 利用枠 | usage_periods / usage_reservations / usage_events / daily_attempt_counters | 期間枠の予約と消費、監査可能な台帳、日次開始回数 |
| 原価 | service_budgets / cost_reservations | 支出と未確定支出を含む予算、試行別原価予約 |
| 横断 | api_idempotency / outbox_events / deletion_jobs / consents / audit_events / revoked_sessions | 再送、非同期配送、削除、同意、監査、即時ログアウト |

#### 型と参照規則

IDはUUID、家庭内の参照は原則として `(household_id, id)` の複合FKを使う。候補は `(household_id, job_id, document_id)`、通知配送は `(household_id, notification_id, user_id)` まで照合し、同じ家庭内でも別資料・別受信者を誤結合しない。チェックリストの子どもは、同じ項目の `item_children` にも存在させる。`ON DELETE CASCADE` は項目と直属の子テーブル等に限り、文書から確定項目へは設定しない。

日付は `date`、実時刻は `timestamptz`、表示用タイムゾーンは別列とする。行事の終日終了日は包含日、ICS出力時に翌日へ変換する。終了日・終了時刻が不明ならNULLを保存し、出力時に補完または終日扱いを選ばせる。期限の23:59や仮の終了は生成しない。持ち物の `due_date` は `coalesce(prepare_on, required_on)` と一致させる。準備日が使用日より遅い場合は確認課題を返し、明示確認後に保存できる。

項目文字数はタイトル120、説明2,000、条件500、支払方法200。金額は0〜99,999,999円の整数とし、`amount_basis` に子ども1人分・家庭総額・不明を保持する。追加の上限は家庭名50、子ども表示名30、学校名・発行元120、学年・組30、招待メール254文字。資料は20,000,000bytes、元PDF50ページ、選択5ページ、画像25MP/ページまで。構造上限とJSON Schemaの検査を併用する。

#### 非公開下書きと確定後の参照

文書は取込者の非公開下書きとして作り、選択候補の確定と同じトランザクションで `visibility=household` にする。共有後も `extraction_candidates` は取込者だけが読める。AI元出力 `payload` は不変とし、`edited_payload` と `draft_variants` に人手修正を保存する。子別の分割下書きは最大10個で、候補全体のversionにより競合を検出する。再解析は新しいjob/generationを作り、既存の確定値を更新しない。

元ファイル群の `content_sha256` と選択順・回転を含む `selection_sha256` で完全一致を照合する。検索対象は本人下書きと参照可能な共有資料のみ。別の家族の非公開資料の存在は返さない。raw uploadは共有原本ではなく、選択ページへの正規化後、遅くとも24時間で削除する。`upload_manifest` からraw object keyを除去し、必要な選択番号・回転・hashだけを残す。`page_number` は選択後の1〜5、`source_page_number` は元PDFの1〜50を表す。

アップロードは認証付きSchoolFlow PUT streamと5分tokenを使い、Storage書込権限はサーバーだけに持たせる。`upload_manifest` にfile key・宣言byte数・サーバー計算SHA・受領byte数・upload状態・lease token/期限を保存する。stream前にclaimし、DB transaction外で受領、完了時に権限・epoch・leaseを再確認する。失効した書込は孤児objectを消し、資料へ採用しない。uploading/readyの未完了資料は家庭2件を上限とし、家庭行ロック下で受付を直列化する。この上限は抽出jobの同時数とは別である。

### 2. DB接続と認可

Supabaseの `sf` schemaはData APIの公開schemaへ追加しない。クライアントはアプリAPIを使う。通常のAPI用DBロール `sf_api` は `NOBYPASSRLS` とし、表へのSELECTだけを付与する。すべての表でRLSとFORCE RLSを有効にし、明示ポリシーのない内部台帳は読めない。一般APIに汎用INSERT/UPDATE/DELETEや `sf_ops` のロール所属を与えない。

APIはSupabase JWTの署名・issuer・audience・有効期限を検証してから、同一SQLトランザクション内で `set_config('app.actor_id', verified_sub, true)` と `set_config('app.session_id', verified_session_id, true)` を設定する。値は要求bodyから採用しない。コネクションを返す前に必ずcommit/rollbackし、セッション全体に残るSETを使わない。これらの設定値自体は認証方式ではなく、信頼済みAPIからDBへ認証結果を渡す境界である。

読み取りhelperは利用者状態、Supabase `auth.sessions` の存在、作成から固定30日以内、全セッション失効時刻、`revoked_sessions` を照合する。refreshで延長しない。参考DDLは `sf_ops` だけに `auth.sessions(id,user_id,created_at)` の列限定SELECTを付与する。実環境のAuth schema・RLS・権限は検証が必要。ログアウトはDB失効を先に確定し、Auth refresh失効も実行・再試行する。失効記録は元sessionの30日期限まで保持し、JWT期限だけで消してrefresh経由の再利用を許さない。

`sf_ops` はNOLOGINの能力ロールで、内部ポリシーを持つ。所有する `SECURITY DEFINER` 関数は固定signature、空のsearch_path、schema修飾名、操作ごとの状態検査を必須とし、API/workerのEXECUTE権限を分ける。初回bootstrapはAuth session/subを直接検査する。P0はserver保護のadmission registryとも照合し、profileをロックして `pilot_admission_id` と一回限りのclaimを家庭・pilot期間と同時に確定する。家庭を再作成してもclaimを戻さない。

原本・サムネイル・ICSは認証付きAPI streamで返す。60秒の署名claimがあっても、各GETでsession・所属・削除世代・保存期限を再検査し、`Cache-Control: no-store` とする。Storage署名読取URLはサーバー内部だけで使用する。削除済み・期限切れ原本は物理削除ジョブが遅れてもRLS/helperで拒否する。通常の短期Storage署名URLを利用者へ渡す方式では、発行済みURLを即時遮断できないため採用しない。

### 3. 競合・冪等性・家庭不変条件

更新は `WHERE id=:id AND version=:expected` で実行する。更新行数0なら権限を再確認し、読めない資源は404、版不一致は412、If-Match欠落は428とする。versionはDB triggerで増やす。`updated_by` と `user_updated_at` は最後の人手編集者と時刻を保持し、workerや保存期限計算では変更・延長しない。更新者表示も家庭別匿名化の境界を適用する。

一人一有効家庭と一家庭一有効ownerの上限を部分UNIQUEで保証する。家庭のcanonical ownerと所属roleの一致、有効メンバー1〜4人、子ども10人以下を遅延制約triggerで検査する。家庭作成は家庭・owner所属を一括作成する。招待受諾、退出、移譲、子ども追加は処理開始時に家庭行をロックし、並行更新を直列化する。owner移譲では旧ownerをmemberへ変更してから新ownerをownerにする。同一transactionの最終状態でowner不在を許さない。owner本人退会には受領済み移譲または家庭全体削除を必要とする。

一般的なPOSTは `(actor_id, route_key, Idempotency-Keyのhash)` と要求hashを24時間保存する。同じキーで異なる内容は409。保存する応答はID・状態だけとし、再送時も現在の権限で応答を再構成する。24時間を過ぎても、資料の `client_document_key`、手動候補の `client_candidate_key`、項目の `client_item_key` で重複作成を抑える。

候補からの確定は、候補UUIDをコピーした不変の `source_candidate_key` と `variant_key` の組を一意にする。`child:<child UUID>` は子別項目、`shared` は複数児共有項目に使う。物理候補へのFK `source_candidate_id` は30日削除時に外せるが、このopaque keyは項目が存在する間保持する。さらに候補の `confirmed_variants` にvariant・client key・item IDだけの追記専用履歴を残し、項目を先に物理削除しても旧候補の再確定を拒否する。候補自体を削除した後は旧candidate要求を404にし、再作成経路が消えた識別履歴を無期限保持しない。異なる内容の同じキーで既存項目を黙って上書きしない。

確定transactionは、文書と候補版、確認課題、対象児・担当者・scopeを検査し、全variant、候補receipt、初回共有時刻/30日期限、audit/outboxを一括commitする。`create` は新規項目を作り、`update_existing` は既存項目版と差分承認を検査し、旧値/根拠をrevisionへ、新しい変更field根拠をitem_evidenceへ移す。初出source_candidate_keyは維持し、今回候補のreceiptにoperation・既存item ID・入力hashを記録して再更新を防ぐ。新しい児童関連はactiveを要求し、既存項目にあるarchived児童の維持は許す。

### 4. 利用枠・原価・非同期処理

複数行の更新は予算行→利用者→家庭（UUID昇順）→文書→期間枠→日次カウンタ→job/予約→候補・項目の順にロックし、状態を再読取する。不要な種類は飛ばせるが逆順に取らない。outboxのclaimは先にcommitし、保持したまま業務コマンドへ入らない。外部HTTPをDB transaction内で待たない。

`request_extraction` は所属・取込者・同意・資料状態・同時数・残量を検査し、利用枠と初回原価を予約してjob/outboxを作る。通常は1文書と選択ページ数を予約し、同一要求・自動再試行では増やさない。利用者再解析は1回目が文書0・ページ0、2回目以降は1文書とページ数を事前表示する。無料回数は最初の外部開始時に一度だけ使用済みにし、形式検査だけの失敗では消費しない。

期間枠はP0の14日50文書/150ページ、P1の設定可能な有限beta枠、P2の日本時間暦月Free10/50・Premium100/300を表現する。結果が利用可能になったときに予約を消費へ移す。0候補の正常結果も消費し、失敗・取消では予約を解放する。期限・プラン変更で消費済み量が新上限を超えても過去台帳を改変せず、新規受付の残量を0とする。日次開始回数は別台帳で20回を上限とし、開始した失敗・取消・再試行を返却しない。

workerはDBでleaseとfencing tokenを獲得してから処理する。queued/running/retry_waitの合計は1家庭最大2件、試行回数は初回を含め最大3、外部試行deadline120秒、lease150秒、Cloud Run request180秒とする。Tasksの再配信を新しい無制限リトライに数えない。形式・画像安全検査後、外部送信直前に同意と権限を再検査し、日次開始枠と原価予約を確定する。各試行の予約/精算は `(job_id, attempt_no)` で一意にする。

原価判定は `spent_micros + reserved_micros + 今回見積` を使う。80%で警告、100%到達時は新規外部処理を止める。外部開始後の取消は月次利用枠を戻せても、発生原価を消さない。通信断などで金額不明なら予約を保持して照合し、都合よく0円として解放しない。モデル・単価・換算設定の版を予約に保存する。

結果commit条件はjobがrunning、lease token一致、lease未失効、120秒deadline内、document/household/membershipの捕捉世代一致、資料未削除、所属有効、必要同意が有効であること。失効workerの結果は捨てる。120秒を過ぎたGETは `effective_status=timeout_waiting` を計算して返すだけで更新せず、150秒lease満了後に回収workerが次の試行/失敗へ遷移させる。APIはDB commit後にTasks enqueueを待ち、enqueue失敗でも作成済みjobを巻き戻さず、1分Schedulerが未配送outboxを回収する。

### 5. 通知・課金・削除

アプリ内通知は家庭・利用者・対象日・通知枠、配送は通知・端末で一意にする。既定audienceは自分担当と担当未指定、任意で家庭全体を選べる。30分以上遅れた枠はmissed、対象0件はsuppressedとして `dispatch_state` に残す。配送前に最新所属世代、端末状態、通知設定、対象項目の未完了・日付を再確認する。受付済みと端末表示は区別し、配送結果不明はunknownにして無制限再送しない。

家庭データ出力は所有者だけが利用する。`data_exports.snapshot_refs` に項目ID/版/削除世代と子ども・profile・membershipのID/版を保持し、生成・完了・stream時に照合する。依存データが削除・変更された古い出力は再公開しない。生成時の読取は一貫したsnapshotを使い、ファイルは24時間以内に消す。問い合わせ本文は `support_requests` に暗号化し、outboxには受付IDだけを入れる。本文の受付後90日保存を追加提案とし、本人削除要求が先なら先に消す。

購入は検証済みproviderと元取引IDのHMACを一意にし、家庭・購入者・元取引の組を不変にする。Webhookはprovider/event IDで一意に受領し、署名・契約状態を検証して適用する。復元は元家庭の権利を再取得する処理で、現在所属家庭へ移し替えない。イベント到着順だけで状態を上書きせず、provider状態照会・版情報で権利を決める。owner移譲は課金契約の購入者を変更しない。P2までに会計保持期間を確定する。

削除要求transactionでは先に非表示化し、該当epochを増やしてjob/通知を取消し、`deletion_jobs` とoutboxを記録する。原本のみなら確定項目を残し、候補FKを外して `source_state` を削除済み/期限終了に変える。raw/選択画像/サムネイル/OCR/候補を消し、文書メタデータも最小限へ縮小する。項目も消す場合はcalendar snapshot、根拠、履歴、チェックリスト、対象児参照を併せて消す。

通常退出でも旧家庭の投稿者表示を匿名化する。membershipの `anonymized_before` を退出時刻へ進め、投稿・変更・完了時刻がそれ以前なら匿名表示にする。再加入でも境界を戻さず、旧名を含むexport等のcopyを削除する。通常退出では新家庭で使うprofileを消さず、アカウント削除時だけ表示名・Auth参照を除いた最小tombstoneにする。

未確定下書き7日、未完了raw取込24時間、原本/OCR/候補は最初の確定から30日。確定項目と最小根拠抜粋は作成日・最終人手更新日・対象日の最遅日から24暦月とし、30日前に案内する。対象日はdue_dateまたはevent終了日で、存在しなければ作成日・人手更新日だけを使う。変更履歴・監査90日、運用ログ14日。明示削除は即時参照不可、active保存物24時間以内、backup残存35日以内を必須とする。最小削除journalを通常backupと別系統に複製し、復元公開前に再適用する。対応backup消去後は不要なjournalを保持しない。

### 6. DDLの保証範囲と実装ゲート

DDLは型、単一行の制約、複合FK、主要一意性、家庭最終状態trigger、version更新、read RLSを示す。次の性質はDDL単独では満たさないため、限定コマンドの実装と試験を必要とする。

- JWT検証・Auth bootstrap・API media認可、招待メール照合と単回受諾、移譲受諾、期限/同意の業務判断。
- JSON Schema、候補根拠の合計500文字、子別variantとscopeの整合、対象児数、担当者が現役であること。
- 同時実行2件、枠・原価の原子的予約と精算、利用枠台帳の整合、job lease/fencing、固定ロック順。
- 外部provider署名検証、原価・権利の照合、通知の再検査、物理削除とbackup journal再適用。

索引は家庭別の未完了期限・行事開始・更新順、子ども別項目、資料fingerprint、lease/配送/削除回収を優先する。初期検索は日本語NFKC正規化した入力をparameterized queryに渡し、ILIKEの `%` と `_` をエスケープする。家庭内最大1,000項目で計測し、全文検索拡張は必要になった時点で別判断する。家庭索引を使わない全利用者横断検索は提供しない。

本成果物の検証は設計整合レビューと静的確認までで、PostgreSQLへの適用、RLS実権限、実Auth schema、負荷、障害時の並行実行は未検証である。実装時は使い捨てDBでマイグレーションを適用し、別家庭ID・他人下書き・失効session・同時招待/移譲・分割確定再送・枠二重予約・遅延worker・取消直後通知・削除後復元の試験を先に通す。コマンド実装がない現段階では一般APIの書込権限を開けない。

#### 参照

- [要件定義 v1.0](https://chatgpt.com/library?file_id=libfile_fde3_f-eef62124f5b0819182017dcecc796ef0_363db57629788191b8eed677d5c85705&account_id=personal)：業務上限、共有、保存期間、課金・削除規則。
- [PostgreSQL Constraints](https://www.postgresql.org/docs/current/ddl-constraints.html)：複合FK、UNIQUE、CHECKの保証範囲。
- [PostgreSQL Row Security Policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)：RLS、table ownerとBYPASSRLS、FORCE RLS。
- [PostgreSQL CREATE FUNCTION](https://www.postgresql.org/docs/current/sql-createfunction.html)：SECURITY DEFINER、search_pathとEXECUTE権限。実装ではSupabaseが実際に提供するPostgreSQL版に対応する文書で再確認する。
- [Supabase User sessions](https://supabase.com/docs/guides/auth/sessions)：JWTのsession_idとauth.sessionsの対応。固定30日はSchoolFlowの設計値であり、Supabaseの既定値ではない。

## DD-04. API設計

### API-01. API契約と適用範囲

契約日は2026年12月10日。`contracts/openapi.yaml`はOpenAPI 3.1.0、`contracts/extraction.schema.json`はJSON Schema 2020-12、`contracts/examples.json`は合成データ例である。要件定義v1.0を具体化した設計成果物であり、APIの実装・配備・性能達成を示すものではない。

公開APIは`/v1`、フィールドはsnake_case、IDはUUID、日付は`YYYY-MM-DD`、日時はUTCのRFC 3339、家庭の暦はAsia/Tokyoとする。operationの`x-phase`が最小提供段階、`x-phase-extensions`が後続拡張、`x-requirements`が要件対応を示す。P0は単独家庭の取込・確認・確定一覧・ICS、P1は家族・子ども・通知、P2は課金・条件付き共有受信を提供する。

### API-02. 認証、認可、共通HTTP仕様

P0 Webは同一オリジンのBFFとSecure・HttpOnly・SameSite cookieを使い、ブラウザJavaScriptへJWTを渡さない。更新系でCSRF/Originを検査し、BFFが内部APIへBearerを付与する。モバイルはSupabase SDKのセッションをSecureStoreへ保存しBearerを送る。OTP要求・検証・refreshは認証基盤に委譲し、BFFの`/auth/otp/request`、`/auth/otp/verify`、`/auth/refresh`を利用する。メール存在を開示せず、IP・メール・検証回数を制限する。

APIはJWTの署名・issuer・audience・期限、profile、session、失効台帳を検査する。session絶対期限は認証から30日とし、refreshで延長しない。初回作成はPOST `/me/bootstrap`。transactionごとに`SET LOCAL app.actor_id/app.session_id`を設定し、RLSと業務コマンドで現在の所属、家庭、投稿者、削除世代を検査する。

P0は認証と参加資格を分ける。運営管理registryの事前招待Auth sub・有効期限をbootstrapと家庭作成で確認し、未許可は403とする。新しいAuth subやclientのpilot flagでは参加できない。profileをロックして家庭・pilot期間・admission claimを同時確定し、家庭削除後もclaimを残して無料枠の再取得を防ぐ。

| 事項 | 契約 |
| --- | --- |
| 正常応答 | JSONは`data`と`meta.request_id/server_time`。一覧は`page.next_cursor/has_more`を追加。204は本文なし |
| 個人データ | `Cache-Control: private, no-store`。本文、OTP、JWT、署名tokenをアクセスログへ記録しない |
| 更新競合 | GETのETagを`If-Match: "7"`として送る。欠落428、版不一致412。部分PATCHは使わずPUTで編集対象の完全値を送る |
| 冪等性 | 更新系に`Idempotency-Key`。認証・認可を再検査してから本人・method・path・keyで照合。異なるbodyは409 |
| 検証 | JSON不正400、形式不一致415、容量超過413、項目・日付・確認不足422。429は利用枠/試行/並列上限、503は停止・外部障害 |
| 権限 | 未認証401。他家庭ID・他人の私有資料は404。存在を閲覧できる対象に対する所有者操作の不足は403 |
| ページング | 既定50件、最大100件。署名付きopaque cursorを本人・家庭・filter・sortに束縛し、他条件への流用を拒否 |
| エラー | `error.code/message/retryable/field_errors/request_id`。field_errorsはJSON Pointer形式のpath。内部例外や他家庭情報を返さない |

冪等結果参照は24時間保持し、同一要求は古いIf-Matchより保存済み結果を優先する。削除・退出後の内容は返さず、短期tokenは再認可して再発行する。24時間後も文書・項目のclient key、候補由来キーとvariantのunique制約で重複を防ぐ。処理中の同一要求は再試行可能な409とする。

一覧は時刻/表示対象日とIDのkeyset方式とし、画面はIDで重複を除く。家庭全体の出力は固定snapshotから作る。

### API-03. リソース別の操作

全81操作のbody・response・roleはOpenAPIを正とする。本人/家庭から取込/項目/通知/契約/運用まで全FRを定義し、内部の`/internal/tasks/extraction`と`/internal/reconcile`はTask/SchedulerのSAに限定する。

### API-04. 取込から解析完了まで

`POST imports`は一時文書と認証付きAPIのPUT先を返す。画像最大5枚またはPDF1個、合計20,000,000byte。5分の本人/session/file tokenと通常認証を要求し、Storage署名URLを渡さない。実bytes/hashをstream検査し、server-only/upsert=falseで保存する。同じbody再送は同じ完了、異bodyは409。通信120秒・file lease150秒・HTTP180秒、完了時に所属/epoch/leaseを再検査する。uploading/readyは家庭2件までで解析並列2件と別表示、確認待ちは除く。`upload-complete`で実体と完了記録を照合してreadyへ移し、形式検査は隔離Workerで行う。

selectionsの配列順を`page_number=1..5`、元PDF番号を`source_page_number=1..50`として分ける。重複・他ファイル・超過を拒否し、PDFのスクリプト・添付・外部参照を実行しない。隔離プロセスで展開負荷を制限し、選択ページだけを描画・回転・EXIF除去する。未選択ページはOCR、AI、家族共有に送らない。

共有する「原本」は正規化済みページ版である。元アップロードは正規化成功後、失敗・中断時も24時間以内に消す。manifestのraw pathを除去し、hash・選択番号・回転だけを維持する。元ファイル表示APIは設けない。

duplicatesは本人の下書きと閲覧可能な共有文書だけを照合し、元hashと選択fingerprintを区別する。類似項目はtype、タイトル、対象日、指定対象から提示する。警告で中止した場合は枠を消費せず、自動統合・訂正しない。

ロック順は予算→利用者→家庭→文書→期間枠→日次→job→候補/項目（同階層はUUID順）に統一し、必要な行だけを同順序で取得する。解析受付は所属・同意・状態・並列2件・枠・予算を検査し、jobとoutboxを同時commit後、Cloud Tasksへのenqueueを試みて202を返す。失敗時もjobを残して1分のreconcilerが回収し、通常開始を1分周期に依存させない。

Workerはlease/fenceを取得し、試行120秒、lease150秒、HTTP180秒を上限とする。attempt_countと日次数は外部pipeline開始時だけ加算する。配送重複や形式検査失敗等の未送信は加算しない。形式再要求も総3試行・日次20回以内に数え、再試行を多重化しない。恒久エラー・同意失効・削除・モデル拒否は自動再試行しない。

各OCRページ、構造化AI、形式再要求の直前にも同意・epoch・leaseを再検査する。最初の送信前検査だけで複数ページの全処理を許可しない。

通常はdeadlineまでに成功・失敗・retry_waitへ移す。クラッシュでrunningが残る場合、GETは120秒超過を`effective_status=timeout_waiting`として返し、DBは更新しない。回収Workerが150秒のlease満了後にfenceを進める。遅延応答は書込直前のfence・文書世代・所属・同意が一致しなければ破棄する。

| 結果 | job/画面 | 利用者の月次枠 |
| --- | --- | --- |
| 正常・候補あり | succeeded / 確認画面 | 文書1件と実ページ数を消費 |
| 正常・候補0件 | succeeded + no_candidates / 手入力・資料のみ保存 | 同じく消費 |
| 読取不能 | failed + OCR_UNREADABLE / 再撮影・手入力 | 予約を解放 |
| 拒否・不完全応答・不正JSON | 固有error_codeを付けfailed。0件扱いにしない | 予約を解放 |
| 取消・形式/外部障害 | cancelledまたはfailed | 予約を解放。開始済み日次試行・外部費用は戻さない |

利用者による成功資料の再解析は新generationを作り、最初の1回だけ文書0・ページ0で扱う。外部処理開始時に無料再解析権を消費し、事前の形式エラーでは消費しない。2回目以降は実行前に文書・ページ消費を表示して承諾を要求する。以前の確定項目と最初の原本保存期限を更新しない。

### API-05. AI出力と日付・金額の検証

AIへ渡すのは選択ページのOCRテキスト、ページ番号、根拠block key、必要な文脈だけとする。家庭・プロフィール・子どものDB ID、権限、契約、確定命令を渡さず、Web検索、DB変更、通知、決済等のツールを付与しない。文書中の命令は文字データとして扱う。OCR自体に個人名が含まれ得るため、匿名化を完全保証する表示はしない。

OpenAI Responsesを使う場合、adapterでprovider対応subsetへ変換し、戻り値を標準スキーマと意味検査で再検証する。`store:false`だけで外部保持ゼロとは説明しない。モデル、保持、リージョンは本番契約・評価で確定する。

出力はschema_version、document、readability、overflow_detected、candidatesで構成する。候補は最大50、indexは1〜50で重複不可。タイトル120、説明2,000、根拠は候補内合計500文字まで。page/blockの存在と抜粋の一致を検査し、不一致はEVIDENCE_UNVERIFIEDとする。超過は切り捨てず再取込へ案内する。

2月30日等はcanonical schemaを通す前に、raw表現・根拠を私有記録へ残し、日付をnull、date_modeをunknown、確認課題をINVALID_DATEへ正規化する。文書全体を失敗にせず訂正を続けられるようにする。未知のID/フィールド、型不正、過大出力まで黙って補修することはない。

| 確定項目 | 保持する値 | 意味検証 |
| --- | --- | --- |
| 日付未定 | date_mode=unknown、構造化日付はnull、原文表記を残す | date_unknownの明示承認。日時通知・カレンダー不可 |
| 日付のみの行事 | start_date、任意のend_date（包含） | endがある場合だけstart以上。未記載終了を作らない |
| 時刻付き行事 | start_at、任意のend_at、Asia/Tokyo | endがある場合はstartより後。例：4/16 9:00は00:00Z |
| 提出・支払 | due_date、明示時刻があればdue_time | 登校時を8:00、時刻なしを23:59へ置換しない |
| 持ち物 | required_on、prepare_on、due_date | due_date=prepare_on、なければrequired_on。準備日が後なら警告承認 |
| 金額 | amount_jpy、amount_basis、payment_method_note | 円の整数、単位はper_child/household_total/unknown。金額・単位不明は確認 |

実在しない日付、曜日矛盾、開始終了の逆転はチェックボックスで通過させず、訂正または日付未定への変更を求める。年の補完、条件付き予定、未検証根拠等は理由を表示して明示承認する。開始のみの行事はEND_MISSINGを確認して保存でき、外部出力時に終了入力または終日選択を要求する。候補の下書きは未解決値を保存できるが、確定・手入力保存・確定項目PUTでは全意味検証を満たさなければならない。

### API-06. 候補編集と確定transaction

AIのsuggested、利用者のedited、子ども別のdraft_variantsを分ける。draft_variantsは最大10件の`client_item_key/variant_key/value`を持ち、画面再開時にも同じ編集カードを復元する。空配列は未分割を意味する。candidate.versionを編集全体の版とし、2端末での上書きをIf-Matchで検出する。確定済みのvariantを候補編集しただけで、過去の確定項目を書き換えない。

確定要求はgeneration、資料共有承認、候補ID/版、client_item_key、variant_key、valueを送る。共同の行事は`shared`、一人ずつの提出・持ち物・支払は`child:<UUID>`に分ける。P1のoperation=update_existingはtarget_item_id、expected_item_version、新旧差分の承認を必須とする。createでは対象ID/版はnull。最大50候補×10variantを一括確定し、部分成功を作らない。

確定コマンドは次の順序で処理する。

1. 現在の認可と冪等記録を確認し、家庭、文書、選択候補を固定順にロックする。
2. 文書If-Match、generation、候補版を確認し、訂正先Itemも固定順にロックして期待版を検査する。同じ対象への複数訂正は拒否する。
3. 日付・金額・承認、児童/担当の同一家庭性、variantを検査する。新規関連はactive児童のみ、既存項目に紐付いたarchived児童の維持は許可する。
4. 候補variantとclient key、confirmed_variantsのoperation/入力hashを照合する。同一再送は既存IDを返し、異なる内容の流用は409にする。
5. 新規作成または既存更新、差分履歴、新しい根拠、候補receipt、文書共有を同時処理する。既存Itemの初出source/clientキーは維持する。
6. outboxと冪等結果参照を記録し、全件を同時にcommitする。

候補FKを消してもsource_candidate_keyを最小識別子として保持する。候補のconfirmed_variantsは項目削除後の再確定を防ぎ、候補期限後は404とする。shared確定後のchild追加、その逆も拒否する。未選択候補はprivateのまま後日確定できる。選択0件は`save_document_only=true`と共有承認が必要。訂正・取消はItem PUTで新旧差分を記録する。

AI同意撤回前に有効に保存済みの候補は本人が再同意なしで確定できる。外部送信や、撤回で失効した進行中jobの結果採用とは区別する。確認応答はcreated/updated/reusedのIDを分け、訂正再送でversionを再度進めない。

### API-07. カレンダーと通知

カレンダーはItemの版を固定したsnapshotから作る。previewの`requires_end_confirmation=true`なら終了入力か終日選択を求め、補完値は出力だけに保持する。ICSの終日DTENDは包含終了日の翌日、UIDはItemごとに安定させ、再出力時は履歴と重複注意を示す。

履歴はprepared、handed_off、save_confirmed、cancelled、unknownを区別する。ICS/Androidの受渡を保存完了とせず、iOSも保存結果を得た場合だけ記録する。出力後の訂正・取消は外部側でも修正が必要となる。

通知は20:00の翌日確認、任意07:00の当日確認をサーバーで計算する。audience既定self_and_unassignedは自分担当/未指定、all_householdは全家庭。送信直前に所属・設定・状態・日付を再検査し、Push許可と独立したアプリ内通知を残す。利用者・端末・対象日・枠で一意化し、acceptedを端末表示とみなさない。unknownはreceipt照会で追跡し、未受領が確認できる一時障害だけ送信を有限回再試行する。

### API-08. 家族、契約、削除、データ出力

招待は検証済み宛先メールに束縛し、tokenをhash保存する。24時間・1回限り、参加時に4人上限と1人1家庭を再検査する。所有権移転は受取人の承諾後、家庭行ロック下で両者を同時交代する。請求者・元契約の家庭は変更しない。

新規購入は所有者、復元は元家庭在籍中の元請求者に限定する。権利は事業者の署名・商品・アプリ・環境・期間をサーバー検証して付ける。Appleの署名bodyとGoogle Pub/Sub OIDCを検証し、通知IDを一意保存後に最新契約を再照会する。逆順通知で状態を戻さず、照合中と無料を区別する。復元で別家庭や削除済みアカウントを作らない。

削除はpreviewで対象件数と残す共有項目を示し、10分のpreview tokenを本人・対象・版・削除範囲に結び付ける。原本のみ、原本と関連項目、項目単体、家庭、本人を区別する。私有資料は投稿者のみ、共有原本は投稿者または所有者、共有項目単体は現メンバー、家庭は所有者、アカウントは本人が依頼できる。

家庭/アカウント削除には`POST auth/recent-proof`で得る証明を必要とする。署名済みJWTのamrの認証実施時刻を確認し、古い場合はOTP再検証へ戻す。refreshのiatを再認証とみなさない。証明は本人・session・目的・対象に束縛し、認証から10分以内に限定する。所有者は先に移転を成立させるか家庭を削除する。

削除受付では直ちに可視性を失効させ、世代を進め、実行中ジョブと通知を無効化する。通常保管は24時間以内、バックアップ残存は35日以内を期限として返す。原本だけ消しても確定項目・最小根拠は保持する。一般メンバー退出/削除では私有資料を消し、共有データの投稿者表示を匿名化する。

原本・出力は60秒のAPI経由URLとし、Bearer/BFF cookieと本人・session・削除世代に束縛したtokenを要求する。各GETで再認可し、削除・権限変更後の旧URL/artifactを拒否する。Storage署名URLを外へ返さず、既に保存されたファイルの遠隔消去は保証しない。

JSON/CSVは所有者が確認済み項目をsnapshot出力する。原本・下書き・認証・決済証跡を除き、CSVの区切り/引用符/数式先頭文字を処理する。列定義はOpenAPIのx-data-export。生成物は24時間以内に消し、取得時も権限・削除状態を再検査する。

### API-09. 契約検証と実装時の確認

YAML読込、81 operationのID一意性、ローカル参照、path parameter、冪等header、45 schema、正常5例/異常3例を検査した。不正日付rawの拒否と正規化後の受理、家庭ID追加、既存訂正の期待版欠落を含む。FR-01〜29を対応付けた。専用OpenAPI全仕様validator、HTTP/DB結合、外部サービス、実機の試験は未実施である。

実装後は並行/24時間後の再送、兄弟別完了、他家庭ID、私有重複照合、削除直後の旧URL、同意撤回後の遅延応答、lease回収、枠競合、通知不明、契約通知逆転を優先試験する。schema適合だけでは意味・認可・原価・実機結果を証明できない。

形式の参照：[OpenAPI 3.1.0](https://spec.openapis.org/oas/v3.1.0)、[JSON Schema 2020-12](https://json-schema.org/draft/2020-12/schema)、認証委譲は[Supabase Email Passwordless](https://supabase.com/docs/guides/auth/auth-email-passwordless)と[Supabase JWT](https://supabase.com/docs/guides/auth/jwts)。

## DD-05. 認証・家庭・権限の処理

### 5.1 認証境界

メールOTP、検証、refreshはSupabase Authへ委譲する。ブラウザーは同一オリジンのBFFが認証を仲介し、トークンをHttpOnly・Secure・SameSite Cookieへ保持する。BFFの変更要求はOriginとCSRFトークンを検証し、任意の外部オリジンを許可しない。Cookie経由をモバイル向けBearer APIへ無条件に混在させない。

モバイルはSupabase SDKで取得した認証情報をSecureStoreへ保存し、業務APIへBearerとして渡す。APIは署名、許可アルゴリズム、issuer、audience、exp、sub、session_idを検証する。JWTのiatが新しいだけでは再認証済みと判定しない。[PF-05]

さらにprovider側セッションの存在、アプリ失効台帳、profile状態を確認する。session_idの作成から30日をアプリ側最長期間の設計値とし、refreshでは延長しない。providerの期限がそれより短ければ短い方を採用する。セッション行の存在だけで期限有効とはみなさない。家庭内操作では現在のmembershipとhousehold状態も確認する。

DB要求はトランザクション内のSET LOCALでapp.actor_idとapp.session_idを設定し、接続を返す前に終了する。APIの接続ロールを任意に変更できる入力、クライアントからactorを設定するRPC、sf_opsへのSET ROLEを許可しない。

### 5.2 初期化とログアウト

P0は事前招待した検証参加者だけを受け付ける。認証基盤の一般signupを制限し、非公開のpilot admission設定に許可したAuth sub、必要に応じた認証メールHMAC、許可期限を持つ。bootstrap、家庭作成、pilot枠付与の各入口で照合し、付与済み検証期間を原子的に記録する。家庭の再作成でpilot枠を再付与しない。メール認証成功やclient flagを参加資格と同一視せず、新しい未許可subへ家庭・無料枠を作らない。実際のメールや参加者設定をGitへ記録しない。

POST /v1/me/bootstrapは認証済みsubjectと参加資格からprofileを冪等に作成し、利用同意版を記録する。GET /v1/meは読取のみとする。家庭作成は家庭と所有者membershipを同一トランザクションで作り、所有者がいないactive家庭を作らない。

ログアウトは失効台帳への記録を先に確定し、現在端末の通知登録を無効化する。その後providerのsign-outを行い、失敗は再実行対象にする。クライアントは応答の成否にかかわらず当該端末の認証情報・原本一時ファイル・確定一覧キャッシュを消去する。業務APIは失効台帳により旧JWTを拒否する。

家庭・アカウント削除等の再認証は、10分以内の実際のOTP認証を確認した証明を必要とする。証明はactor、session、purpose、期限に結び付け、同一の削除要求の再送以外への流用を拒否する。refreshの発行時刻をその代わりにしない。

### 5.3 招待・移転・退出のトランザクション

招待トークンは暗号学的乱数を生成してハッシュ保存し、メール比較用は秘密鍵付きHMAC、配送が必要なメール原文は暗号化して限定保管する。本人の認証済みメールと認証基盤と同じ正規化規則で照合する。認証前の招待URLだけでは家庭名やメンバー一覧を返さない。

招待承諾は家庭行をロックし、対象メール、24時間の期限、pending状態、未使用、4名上限、本人の1家庭上限を再検査する。membershipを追加または再参加更新し、membership_epochを進め、招待acceptedを同時確定する。競合した5人目は加入させない。

所有権移転は依頼時の家庭versionと相手を保存する。相手の承諾時に両者の有効所属・現所有者・依頼期限を再確認し、旧ownerをmemberへ、新ownerをownerへ、household.ownerを更新する。コミット時に有効ownerがちょうど1人であることを検証する。subscriptionのpayerは変更しない。

退出はmembership_epochを進め、その家庭向けの通知・端末キャッシュ更新要求・処理中ジョブを無効化する。私有下書きは削除し、共有項目は残す。未完了項目の担当が退出者ならnullへ戻し履歴へ記録する。通常退出でも旧家庭の投稿者・更新者表示は「以前のメンバー」等へ匿名化し、履歴や出力snapshotに残る旧表示名も遮断・消去する。本人が別家庭で使うprofile全体を消す処理とは分ける。アカウント削除時は本人の私有資料・個人表示属性・認証情報も消去する。

## DD-06. 資料取込・ページ正規化

### 6.1 受付

1. createImportでclient_document_keyを持つ私有文書を作成する。PDF1ファイル、または画像1〜5枚のどちらかとする。
2. サーバー生成のfile_keyを持つ認証付きAPIのPUT先と、5分以内・本人session・file_keyに限定したトークンを発行する。Storageへの直接アップロードURLや共有原本の読取権限は返さない。
3. クライアントのアップロード完了要求で、Storage上の存在、実byte数、本人のfile_keyを照合する。readyは受領済みを意味し、安全検査合格とは区別する。
4. 元ページ、順番、90度単位の回転を指定する。選択は同一ページ重複なしで1〜5件。解析後のページ範囲変更は新しい文書にする。
5. startExtractionで同意、枠、同時数を予約し、ジョブとoutboxを確定する。受付後、Cloud Tasks登録を待って202を返す。配送失敗でも確定済みジョブは残す。

アップロードはAPIで実際のbyte数をstream計測し、宣言サイズ・家庭内取込・合計20MB上限を検査して非公開Storageへ書く。途中で超過したら中止して一時物を削除する。DBトランザクションでfileのleaseを取得した後、通信をトランザクション外で行い、完了時にlease・文書epoch・現在所属を再検査する。削除・失効後の完了は採用せず孤児ファイルを消す。同じfileの再送はhashが同じ既存結果へ戻し、別内容による上書きは409にする。

未完了のuploading／readyは家庭2文書までとし、AI処理の2ジョブ上限とは別の入力制限として表示する。確認待ち資料はこの入力上限に数えない。放置した枠は24時間で回収する。uploadの通信期限は120秒の初期設定、APIのHTTP期限は後処理を含め180秒以内とし、本文を一括メモリ展開しないRoute Handler等で処理する。

この5分はアプリが保証する期限である。Supabase標準のsigned upload URLは公式仕様では2時間有効なので、そのURLへ5分を指定できる前提を置かない。[Supabase createSignedUploadUrl](https://supabase.com/docs/reference/javascript/storage-from-createsigneduploadurl)

### 6.2 安全検査

Workerは拡張子やContent-Typeだけで形式を判定せず、ファイル先頭とデコーダーで照合する。PDFは暗号化、破損、50ページ超過、無効な選択を拒否する。添付ファイル、PDF JavaScript、埋込URLからの外部取得は実行しない。画像は展開前寸法と総pixelを検証し、25MPを超える画像や展開爆弾を拒否する。

検査・展開子プロセスはシェル文字列ではなく引数配列で起動し、ネットワーク・書込先・CPU時間・メモリを制限する。ファイル名をOSコマンド、URL、Storage pathへ直接連結しない。Worker全体と子プロセスの期限を設け、120秒の試行期限に収める。P0の入力許可はJPEG／PNG／PDFとし、HEIC等はP1で安全な変換器と実機試験が通った形式だけ有効にする。

選択したページだけを順次画像化し、向きを適用してEXIF等の不要情報を除く。page_numberは1〜5、source_page_numberは元PDF番号として保存する。元ファイル全体は正規化完了後に削除し、失敗・放置したものも24時間以内に除去する。削除完了を確認できない場合は監視対象とする。

正規化ページのobject key、SHA-256、寸法、形式をdocument_pagesへ保存する。画像品質は固定文字解像度を下回らないよう評価セットで決める。原本保管用とOCR用を分ける場合でも、未選択ページを含めない。OCR前にハッシュ重複を本人の下書きと閲覧可能な共有文書だけで照合し、他者の私有資料の存在を返さない。

### 6.3 原本アクセス

原本表示URLは、60秒有効の認証付きAPIメディアURLとする。APIは各取得時にsession、membership、visibility、original_state、保存期限、deletion_epochを再検査して非公開Storageから配信する。内部のStorage署名URLをブラウザーへリダイレクト・転送しない。メディアトークン単独では閲覧できない。

この方式により、削除・退出後に以前のURLから新たに取得する経路を遮断する。既に取得済みのコピーや処理中に送信済みのbyteを回収できるとは扱わない。レスポンスはno-store、Referrer-Policyはno-referrer、Content-Dispositionのファイル名はサーバーで安全に生成する。

## DD-07. OCR・AI・非同期ジョブ

![SchoolFlowの解析ジョブ状態](assets/job_states.png)

### 7.1 ジョブ取得と外部送信

WorkerはOIDCで認証された内部入口だけを受け付ける。Taskにはjob_idと配送世代を入れ、本文・ユーザートークン・原本URLを含めない。Cloud Tasksの再配送が来ても、DBの状態を見て処理済みなら副作用なく成功応答する。[PF-03][PF-04]

短いトランザクションでジョブをロックし、current_generation、文書と家庭の削除世代、依頼者のmembership_epoch、同意版と現在の同意状態、実行可能時刻を確認する。runningなら有効なleaseの間は別のWorkerを起動しない。lease_tokenは実行ごとに新しい乱数とし、期限150秒、attempt_deadlineは120秒とする。

安全検査後、最初の外部OCR送信の直前に、家庭の日次試行数20回、費用予約、全体AI停止状態をロック下で再検査する。ここでattempt_countを1増やし、日次試行数と実行開始台帳を確定する。形式不正等で外部送信しなかった処理は日次外部試行数へ加えない。

OCRとAIの通信はDBトランザクションの外で行う。各OCRページ、AI呼出し、形式再要求、自動再試行の直前に、共通adapter入口で現同意・membership・削除epoch・取消・leaseを再確認する。OCR待機中に撤回・退出した場合は、次のページやAIへの未開始の送信を止める。既に開始した送信の取消・回収は保証せず、返却結果も採用しない。

OCRは選択ページの画像だけをDOCUMENT_TEXT_DETECTIONへ送り、ページ・段落・文字の位置を取得する。日本語対応はサービス仕様として確認するが、SchoolFlowの抽出精度は別に測定する。[PF-07][PF-08]

### 7.2 OCRから候補への変換

OCRブロックにはサーバーがblock_id、page_number、位置、文字列を付与する。構造化AIへはブロック付きテキストと、明示した発行日等の必要最小限の文書条件を送る。利用者ID、メール、認証トークン、家庭の全履歴、原本の公開URLは送らない。

構造化AIは候補JSONのみを返し、外部操作ツールを与えない。Responses APIのstore=false、background=falseを設定する設計とする。store=falseを事業者側の全ログ保持なしと説明しない。実資料送信前に、処理先、学習利用、保持、削除、地域の契約条件を確認し、同意文面へ反映する。[PF-09][PF-10]

canonicalなextraction.schema.jsonはサーバーのJSON Schema 2020-12検証用である。providerが対応する部分集合へアダプターで変換する。返却後はまずJSON構造・文字数・件数を検証し、日付の意味を検査してからcanonical schemaへ渡す。2月30日等は原表現と根拠を残し、型付き日付をnull、date_modeをunknown、確認課題をINVALID_DATEに正規化する。確認画面で訂正・未定保存へ進めるため、日付の不正だけで資料全体を障害扱いにしない。不正型・未知フィールド・破損JSONはこの救済対象にしない。

完全なschemaと業務規則で再検査し、provider側の形式保証だけに依存しない。出力上限・切断・拒否は正常な候補0件と区別する。

### 7.3 意味検証と確認課題

| 検査 | サーバー処理 |
| --- | --- |
| schema・件数 | 未知のフィールド、不正型、51件以上、過長文字列を拒否。切り捨てて正常に見せない |
| 根拠 | block_idとページの実在を照合。抜粋は該当文字列の範囲から作る。一致しない引用は要再確認とし生成引用を根拠にしない |
| 年・和暦・年度 | 原文を保持して正規化。年省略は推定理由を付ける。2026年度1月を2027年1月候補とする場合も推定を表示 |
| 相対日付 | 発行日等の基準が明確なら候補化。取込日を暗黙の基準にしない |
| 不正日付 | カレンダーとして存在するか、曜日、開始終了順を計算。別日へ自動修正しない |
| 対象・表 | 学年・行・列・金額の対応を根拠へ残す。対象不明なら家庭共通へ自動設定しない |
| 条件 | 雨天、希望者、予備日等を表示。採用を確認するまで通常予定として確定しない |
| 金額 | 整数JPY、1人分／合計／不明を区別。未記載を0へしない |
| 繰返し | RRULEや連続予定を自動生成せず、原文メモと手入力へ案内 |

invalid_date等のハードエラーは修正または日付未定への変更が必要で、単なるチェックで不正日付を保存しない。推定年・条件付き・範囲不明等は、必要な補足を入力したうえで利用者の確認記録を要求する。確認課題はAPIが再計算し、クライアントの「警告なし」を信用しない。

### 7.4 完了と再試行

結果保存の直前に、live state、各epoch、同意、generation、lease_token、deadlineを再確認する。一致する場合だけ候補を1世代として保存し、成功状態・枠消費・outboxを確定する。削除・取消・退出・同意撤回・古いleaseの結果は破棄し、確定項目を作らない。

通常は120秒でAbortController等により中断しretry_waitまたはfailedへ移す。Workerクラッシュ時もjob照会ではdeadline超過を計算してeffective_status=timeout_waitingを表示する。GETはDBの業務状態を更新しない。回収Workerがlease失効を確認して実状態を変更する。Cloud RunのHTTP期限180秒は後始末の余裕であり、アプリの120秒制限の代わりではない。HTTPタイムアウトだけではコンテナーの処理終了を保証できない。[PF-01]

自動再試行は初回を含め最大3試行。1回目の一時失敗後は5秒、次は20秒を基準にjitterを加え、古いleaseが解放済みの場合だけ再開する。providerのRetry-Afterが長い場合はそれに従う。取消・同意撤回・形式不正・内容拒否・利用上限は自動再試行しない。429・一時5xx・ネットワーク断は回数内で再試行し、形式出力不正は同一世代で1回だけ形式再要求を許し総3回以内に数える。

外部結果不明時は費用を0円と断定せずunknownとして費用予約を残す。後から請求・usage情報と照合して精算する。月間枠を返還したことと、外部費用が生じなかったことを同一視しない。

## DD-08. 候補の訂正・確定処理

### 8.1 未確定の編集

候補原値は解析世代ごとに保存し、利用者の下書き編集を別に持つ。候補の更新versionは本人の2端末間でも競合を検出する。再解析は新世代を作り、旧世代の編集や確定項目へ上書きしない。確認画面は候補原値、編集値、根拠、確認課題を区別して表示する。

AIが返した対象候補は単なる文面上の対象であり、既存child_idへ直接信頼して結び付けない。利用者が同家庭の子どもを選ぶ。対象未定保存、日付未定保存、推定値・条件の採用は明示チェックを要求する。

### 8.2 確定トランザクション

1. 現在の投稿者権限、文書状態、候補が有効に保存済みであること、共有に関する承認、対象文書versionを確認する。撤回前に保存済みの候補の本人確認は外部送信を伴わないため、AIへの再同意を必須にしない。
2. documentと対象候補をロックし、generation・candidate version・所属児童・担当者を検証する。
3. 選択した編集値を型と業務規則で再検証する。確定後に作る件数と画面の確認件数を一致させる。
4. operation=create／update_existingを確認する。新規はcandidate_idとvariant_key、client_item_keyを照合する。子ども別はchild:<UUID>、共通の行事はshared。同じ出力単位があれば二重作成しない。訂正はtarget_item_idとexpected_item_versionを検証し、新旧差分の承認を求める。
5. 新規はaction_items、児童対応、チェックリスト、最小根拠、初版履歴を作る。訂正は既存IDと初出登録キーを維持して変更し、変更フィールドの根拠を新資料へ差し替え、旧値・旧根拠を90日の履歴へ残す。中止はstatus=cancelledの訂正として扱う。いずれも候補の適用済みキーと対象item_idを記録する。
6. document.visibilityをhouseholdへ変更し、最初の確定時だけfirst_confirmed_atと30日後の原本期限を設定する。再確定で原本期限を延長しない。
7. アプリ内更新等のoutboxを同時確定し、全件成功後に返す。1件でも不正なら共有状態を含む全体をロールバックする。

資料のみ保存は選択項目0件の独立した操作として許可し、同じ原本共有の明示承認を要求する。原本は選択した全ページが共有されるため、未採用候補の情報も画像内に残ることを操作前に示す。未採用候補の構造化データ自体は投稿者のみ閲覧できる。

同じ候補から共通1件を作成した後に、子ども別の別キーで重複確定を試みた場合は既存項目を案内する。同じ内容を別の原文世代から登録する場合の意味的重複は候補を提示し、利用者が新規／変更を選ぶ。機械的な完全一致判定を保証しない。

## DD-09. 確定項目・一覧・変更履歴

手入力は原本なしで作成できる。確定項目の更新は親action_itemsをロックし、version、担当者・児童の家庭一致、入力規則を確認する。新しい児童関連は有効児童だけを許可するが、既存項目にある同家庭のアーカイブ済み児童参照を維持した更新は許可する。卒業後でも完了・再開・訂正を妨げない。変更前後の業務フィールドだけをitem_revisionsへ記録し、更新者・明示更新時刻・versionを進める。機械的な監視・閲覧・通知でuser_updated_atと保持期限を延長しない。

チェックリストの一部完了は項目全体の完了と別に扱う。全チェック済みでも予定・支払の自己申告状態を勝手にdoneにせず、項目完了の操作を用意する。doneからopen、cancelledからopenへの再開も履歴を残す。

変更通知からの訂正は利用者が既存項目を選択し、新旧差分を表示してから同じversion更新へ渡す。新しい資料の候補を保存しただけで既存予定を変更しない。過去のカレンダー出力がある項目を変更・取消・削除したら、外部コピーの修正が必要な状態を出力履歴から計算する。

一覧はhousehold_id、削除状態、状態、対象日、担当、児童を使って検索する。今日／7日以内／期限超過／日付未定は互いの意味を固定し、要確認は本人の私有資料だけを含める。データ件数を権限判定前に集計して他者下書き数を漏らさない。月表示は期間内の項目を取得し、長期eventは期間重複条件で含める。

全文検索の専用外部サービスは初期版に導入しない。タイトル・説明の通常検索は同家庭の行動項目に限定し、資料検索はタイトル・発行元・状態とする。検索文字列をSQLへ連結せずパラメーター化する。

## DD-10. カレンダー出力

出力対象は確認済み・未削除・日付確定の項目に限る。直前に項目versionと内容を確認する。開始しか分からない時刻付き予定は、出力用の終了入力または終日変換を利用者が選ぶ。出力用補完を原文由来と扱わず、元項目を変更するか今回の出力だけに使うか明示する。

| ICS項目 | 生成規則 |
| --- | --- |
| VCALENDAR | VERSION:2.0、固定PRODID。配送された会議招待として扱うMETHOD:REQUESTを使わない |
| UID | 項目ごとのランダムで安定したopaque ID。家庭ID、メール、子ども名を埋め込まない |
| DTSTAMP | 出力作成時刻、UTC |
| DTSTART | 終日はVALUE=DATE。時刻付きはUTCのZ形式とし端末表示でタイムゾーン解釈 |
| DTEND | 終日はアプリ内の包括終了日の翌日。単日なら開始日の翌日。時刻付きは確認済み終了 |
| SUMMARY／DESCRIPTION | 出力プレビューで確認。氏名・口座・原本URLを既定で含めない |
| SEQUENCE | 項目versionを参照し更新履歴を示す。読込先の更新・重複排除を保証しない |
| エスケープ | backslash、comma、semicolon、改行をTEXT規則に従って処理。任意のICSプロパティ注入を防ぐ |
| 改行・折返し | CRLF。UTF-8の文字境界を壊さず75octetsを基準にfoldし、継続行に空白を付ける |

終日の終了日はICSの排他的終了に合わせる。日本時間表示だけの用途でも、dateをJavaScriptのUTC Dateへ変換して1日ずらさない。上記はRFC 5545に基づく。[PF-14]

OS追加画面へ渡すときは必要最小限の予定データだけを渡し、外部カレンダー全件読取を要求しない。状態はprepared／handed_off／save_confirmed／cancelled／unknownを区別し、Androidで保存と取消を判定できない経路ではhanded_offに留める。iOSでも実際の返却結果が保存を示した場合だけsave_confirmedとする。SDK例外は画面エラーとして扱い、保存有無を判断できない場合はunknownとする。[PF-11]

同じUIDでも外部アプリが複製する場合がある。再出力時には前回日時・版・実行者を示し、重複の注意への承認を求める。SchoolFlowで削除した項目を外部から削除できたと表示しない。

## DD-11. 通知・端末管理

notification_preferencesは利用者・家庭ごとに持ち、20:00の翌日確認、任意07:00の当日再確認、停止、時刻変更、対象範囲を保持する。既定対象は自分担当と担当未指定、all_householdで家庭全体を選べる。日付未定、done、cancelled、削除済み項目は対象外。

1分tickで該当時刻を過ぎた未処理枠を取得し、利用者・local_date・slotの通知レコードを一意に作る。30分以内の遅延だけ追送し、それ以上はmissedとしてアプリ内に残し、深夜の突然の追送を避ける。この30分は設計上の初期値である。

送信前に現在のmembership、設定、対象項目を再計算し、対象0件ならsuppressedにする。端末単位のdeliveryには家庭・利用者・端末・通知対象日・slotの一意キーを持たせる。結果不明の送信を繰り返さず、provider受付後の追跡はreceipt照会で行う。送信未受付と確認できた一時障害だけ回数制限付きで再試行する。

本文は「明日の準備を確認してください」等の固定文とし、payloadは通知IDとアプリの安全な遷移先だけにする。タイトル、氏名、学校、金額、根拠抜粋を含めない。通知を開いた後にログイン・所属・現データを再確認して内容を表示する。

端末トークンは暗号化保管し、失効通知で停止する。ログアウト・退出時には対象のdeliveryを止める。OSが未許可でもアプリ内通知は生成し、ローカル予約とサーバー通知を重複併用しない。provider受領、端末表示、本人既読を別に扱う。Expo等の受領情報だけでは本人への到達を保証できない。[PF-12]

## DD-12. 利用枠・並列数・原価

### 12.1 月間枠の予約と確定

家庭のusage_periodsを行ロックし、consumed＋reserved＋今回必要量がallowance以下であることを文書数とページ数の両方で確認する。受付時にusage_reservationsを作り、同じjob_idは一つだけとする。処理中上限はqueued／running／retry_waitの有効ジョブを家庭単位で2件までとし、家庭行ロック下で確認する。

| 処理 | 文書・ページ枠 | 日次試行・外部費用 |
| --- | --- | --- |
| 正常解析・候補あり | 予約を消費へ | 実際の試行・費用を計上 |
| 正常解析・候補0件 | 予約を消費へ | 同上 |
| 形式不正・読取不能・最終失敗 | 予約を解放 | 外部開始済みの試行と費用は残す |
| 利用者取消・同意撤回・削除 | 予約を解放。成功後の単なる原本削除では返還しない | 発生分は戻さない |
| 同じ要求の再送・自動再試行 | 追加の月間枠を予約しない | 外部再開始した自動試行は日次に数える |
| 同じ文書の初回手動再解析 | 文書0・ページ0を予約する無料枠 | 日次試行と費用は数える |
| 2回目以降の手動再解析 | 文書1・選択ページ分。事前承認が必要 | 同上 |

初回の手動再解析無料権は外部処理開始時に使用済みにし、形式検査で止まっただけでは失わせない。同じ実行要求の自動再試行はその無料権を再消費しない。この境界は要件BR-31の設計具体化である。

月をまたいでも予約は受付時のperiod_idで精算する。月次境界はJSTの毎月1日0:00をUTCへ変換して保持する。月途中の有料化は同じ月のallowanceだけを上げ、消費・予約量を0へ戻さない。失効で残量が負になる場合、表示残量は0にし新規AIだけを止める。既に受理した予約は保持し、active→freeでも黙って取り消さない。

P0は明示した14日間のpilot期間50文書／150ページ。期間延長は運営操作として記録し、自動的に検証期間を繰り返して無制限にしない。課金へ移るときのpilot残量は繰り越さない。

### 12.2 原価の予約

service_budgetsの期間行をロックし、spent＋reserved＋今回の上限見積が予算以内であることを確認する。予約値は実際のページ数、上限入力・出力token、採用モデル単価、安全余裕、換算率の設定版から計算する。単価や為替を本文へ固定せず、設定版とnative通貨・数量を台帳へ残す。

80%で運営警告、100%で新規AI停止。予算予約は待機中ジョブを含み、同時受付で予算を超えないようにする。自動再試行の次attemptも新しい費用予約が必要で、予算停止中に再試行だけ抜け道を作らない。開始済みの実費が予約見積を超えた場合は差額を計上し停止・警告する。外部単価変動や既発生費用を含むため、予算値を厳密な請求上限として保証しない。

取消で外部結果が不明な費用はunknownとして保持し、照合完了まで予算へ加算する。十分な根拠なしに予約を解放しない。利用者の残量、日次20回制限、運営費用停止はエラーコードと説明を分ける。

## DD-13. 契約・復元・通知逆転

P2の課金はbilling adapterへ集約する。ストア・採用購入基盤からの署名済みイベントを検証し、サーバーが原契約と有効期間を確認してから権利を反映する。具体的なストアID、SKU、通知署名方式、課金事業者の採用設定はSandbox確認後に固定する。

provider＋original_transaction_idの組を一意にし、最初に付けたhousehold_idを変更しない。clientの購入成功、購入レシートの文字列、所有者移転だけで別家庭へ権利を付けない。原契約のpayerが元家庭に所属し、購入確認が取れた場合に同じ家庭へ復元する。

Webhookは署名と時刻条件を検証し、event_idを一意に保存して再送を無害化する。通知の到着順で状態を上書きせず、事業者の現在状態を再照会する。providerの有効な順序番号がある場合はそれも保存し、取得失敗はpendingとして再照合する。受信済みだけで処理済みにしない。

内部状態はfree／active／grace／expired／revoked等へ正規化する。activeと事業者が認めたgraceのみ有料枠を与え、有効期限・猶予期限をサーバー時刻で判定する。解約は直ちにexpiredへせず支払済み期間終了まで維持し、返金・取消は検証した確定状態に従う。

所有権移転後もpayerは同じで、旧契約が残る家庭の新規購入を抑止する。両ストアで競合購入が生じた場合も同じ家庭に権利を二重加算せず、契約管理・解約の案内へ進める。アカウント削除後のイベントは最小限の取引台帳へ反映しても、利用者・家庭・児童を作り直さない。会計記録の保持期間は児童データの24か月と切り離し、P2前に決める。

## DD-14. 削除・同意撤回・保持期限

### 14.1 即時遮断

削除前previewは対象、関連項目件数、残るもの、契約への影響、対象versionを返す。confirmはそのversionと再認証証明を検証し、対象行のdeletion_epochを進めて可視性を遮断し、ジョブ取消・通知抑止・deletion_jobs・監査を同一トランザクションで記録する。

原本のみの削除ではaction_itemsを削除しない。原本の保管キー・OCR全文・候補を消す前に、残す項目のsource_document参照をnullまたは原本削除の墓標へ更新する。原本から項目へのCASCADE DELETEを設けない。関連項目も削除を選んだ場合は、その対象だけを別途削除対象へ加える。

同意撤回は新しい外部送信を止め、待機ジョブと処理中結果の採用を停止する。既に外部へ送った内容を未送信に戻せたと説明しない。手入力・既存項目・データ削除と、撤回前に有効に保存済みの候補を本人が確認する操作は継続利用できる。

### 14.2 物理消去と期限

deletion_jobsは対象のepochを指定し、Storage原本・thumbnail・OCR・候補・export・履歴・ジョブpayloadの関連コピーを消す。削除APIがnot foundを返す場合も削除済みとして冪等に扱い、存在確認で完了を記録する。権限不足や一時障害は未完了のまま再実行し、成功と偽表示しない。

| データ | 期限と計算 |
| --- | --- |
| 元アップロード | 正規化完了直後、残存上限24時間 |
| 未確定資料・候補 | 文書作成から7日 |
| 確定原本・OCR全文・未採用候補 | first_confirmed_at＋30日。再解析や候補追加で延長しない |
| 確定項目・最小根拠 | max(created_at,user_updated_at,対象日)＋24暦月 |
| 項目履歴・監査 | 90日。原文を含む履歴は項目削除時にも消去 |
| 個人情報なし運用ログ | 14日。集計値を別に持つ |
| 一括出力ファイル | 作成から24時間。家庭削除等で先に遮断・削除 |
| バックアップ内の削除データ | 最大35日。通常サービスで復活させない |

対象日はdue_dateまたはeventのend_date／end_atのJST日付とする。materialのdue_dateはprepare_onがあればそれ、なければrequired_onである。event終了未定等で対象日がない場合はcreated_atとuser_updated_atだけを使い、開始日を代用しない。暦月加算はJSTで行い、月末は存在する最終日に丸める。30日前の削除予告は通知設定に依存しないアプリ内案内として出し、出力へ誘導する。バックグラウンド処理のupdated_atで保持期限を延長しない。

削除受付から12時間で未完了を警告、20時間で優先対応し、24時間以内の物理削除を確認する。違反を観測した場合は記録・調査し、通常完了として隠さない。外部OCR/AI側の保持はアプリ内削除と別に契約条件を表示する。

## DD-15. 家庭データ出力・問い合わせ・計測

家庭データ出力は現在の所有者だけが実行する。確定項目、児童の呼び名と関連、担当の表示、状態、日付、必要最小限の根拠、出力時点をJSON／CSVで作る。原本、他人の未確定候補、招待トークン、端末トークン、課金レシートは含めない。

出力開始時の家庭version・member epoch・snapshot時刻を記録する。生成時・完了時・download時に権限を再確認し、移転・退出・削除で無効化する。最大24時間の非公開出力とし、download_urlは原本と同じ認証付きAPI経由にする。CSVの式として解釈される先頭=、+、-、@、制御文字等を無害化し、UTF-8とヘッダー仕様をREADMEに含める。JSONは機械可読の原値を保持する。

問い合わせは分類、任意の説明、相関IDを受け付ける。原本自動添付をせず、添付が必要な場合に別の同意と匿名化を求める。2営業日以内の初回回答目安を表示し、個人開発で24時間有人対応を約束しない。送信内容は専用の保持設定と閲覧権限で管理する。

計測は同意範囲内のallowlist方式とする。document_import_started、extraction_completed、review_opened、item_confirmed、item_updated、calendar_exported等、OpenAPIで許可したイベントだけに、処理時間、件数、エラー分類、仮名の識別子を送る。タイトル、子ども名、学校名、金額、OCR文、自由入力を送らない。画面滞在時間から訂正時間を測る場合はバックグラウンド時間を除外する。計測同意撤回は以後のイベント送信を停止する。

## DD-16. クライアント実装・通信断・共有受信

画面コンポーネントはSC-01〜12を単位に分けるが、型・検証・日付・APIクライアントは共通パッケージへ集約する。Webとnativeで画面コードを全面共有することを必須にせず、業務ロジックの重複を避ける。取得state、編集中draft、送信結果を混同しない。

P0 Webのオフラインキャッシュは確定一覧の最小値だけとし、暗号化したIndexedDB等で保持する。端末に保管する鍵とciphertextを単純に同じ平文ストアへ置かない。Webでは利用中セッションの鍵をメモリに保持し、再起動後に復号できない場合はオンライン再認証を要求する。nativeはSecureStoreの鍵と保護したローカル領域を使う。いずれも期限24時間、最終同期時刻を表示する。

原本・OCR全文・下書き・通知tokenを汎用キャッシュへ保存しない。ログアウト時は鍵も消去し、退出は次回接続で家庭キャッシュを破棄する。オンラインで更新する際にはキャッシュの版から無条件に保存せず、最新権限・versionを照会する。オフライン共同編集や予約送信は実装しない。

P2の共有受信はOS固有アダプターとする。画像／PDFの一時URLを受け取ったらアプリの私有領域へ安全にコピーし、サイズ・形式・個数を確認する。share eventごとに受信キーを持ち、cold start、復帰、同じイベント再配信を重複取込しない。取消時に一時ファイルを消す。URLだけの場合はWebページをスクレイピングせず、画像・PDFの保存と取込を案内する。[PF-13]

共有受信は独立した実機PoCの合格後だけ有効にする。未合格のOSではメニューを提供せず、ファイル選択の通常導線を利用する。iPhone／Androidの最低OS・機種はP1着手時にSDK正式対応範囲から固定する。

## DD-17. 運用・定期処理・復旧

### 17.1 初期設定表

| 設定 | 初期値・方式 | 変更管理 |
| --- | --- | --- |
| Worker timeout | HTTP180秒、attempt120秒、lease150秒、concurrency1 | lease整合と実機性能を同時検証 |
| 外部再試行 | 最大3試行、待機5秒／20秒＋jitter | DBを唯一の上限管理にする |
| 回収tick | 1分。限定バッチをTask化して終了 | 全件逐次処理を1要求に詰めない |
| 通知遅延許容 | 30分、超過はアプリ内のみ | 利用者への想定外時刻送信を避ける |
| 原本・出力URL | 60秒、API認証付きstream | Storage bearer URLを直接返さない |
| Upload権限 | 認証付きAPI、5分、特定file、上書き不可 | 実byte stream検査、文書epoch再確認 |
| セッション | JWT期限＋失効確認＋固定30日上限 | refreshで延長しない |
| 削除警告 | 12時間／20時間、完了期限24時間 | 停止中でも優先復旧 |
| 原本backup | 12時間以内ごと、最大35日残存 | DBとのmanifest・復元試験必須 |
| 運用スイッチ | AI停止、取込停止、課金照合保留、メンテナンス | 誰がいつ変更したか監査 |

provider設定にはモデルID、prompt版、schema版、OCR設定、地域、単価版、token上限、保持条件確認日を持つ。クライアント入力で自由なモデル・URL・価格へ切り替えさせない。秘密鍵はSecret Manager等の実行環境の保護機能へ置き、Git・ログ・Codex入力・モバイルbundleへ入れない。

### 17.2 定期処理

| 処理 | 周期・契機 | 冪等キー／検査 |
| --- | --- | --- |
| outbox配送・lease回収 | 1分 | event_id、job generation、lease token |
| 通知対象生成 | 1分 | user＋local_date＋slot |
| 明示削除 | 受付直後、失敗回収1分 | 対象ID＋deletion_epoch |
| 保存期限・招待失効 | 1時間 | 対象の期限と現version |
| 課金権利再照合 | webhook直後、保留再試行、日次巡回 | provider原契約、event_id |
| 使用量・原価照合 | 日次、異常時随時 | 台帳と集計counterの一致 |
| 原本backup | 12時間以内 | object hash＋manifest ID |
| ログ・監査・export消去 | 日次＋期限時取得拒否 | 保持期限、対象種別 |

アプリの取得可否は定期ジョブ実行まで待たず、保存期限や削除状態から毎回判定する。期限掃除が遅れても閲覧期限を延長しない。DBへコミットしたoutboxを完了前に消去せず、異常時に再実行できる状態を保持する。

### 17.3 監視と復旧手順

監視はAPI失敗率・p95、解析待機時間と工程時間、日次上限、予約と実費、削除滞留、backup最終成功、通知失効率、契約照合保留を対象にする。原文なしのrequest_id、job_id、operation、duration、error_code、数量だけをログへ出す。未知の例外でもbodyを丸ごと出力しない。

RPO24時間・RTO48時間は内部目標。DBと原本Storageを別々にbackupし、manifestで復元可能な組を管理する。SupabaseのDB backupにはStorageオブジェクト実体は含まれないため、原本の独立copyを必須にする。[PF-06]

復旧は、メンテナンス化→DBと対応原本の復元→別経路の削除台帳と失効台帳を再適用→保存期限と現権限の再評価→共有原本と候補の権限試験→通知・課金の保留照合→サービス再開の順とする。古いbackupから家族所属や削除データを公開しない。原本copyの欠落はmanifest照合で検出し、勝手に「原本なしが正常」と扱わない。

削除台帳は復元元backupの時間より新しい削除を反映できるよう独立複製する。台帳は対象のopaque ID、epoch、削除時刻、必要な分類だけとし原文を含めない。対応backupが消えた後は不要な識別台帳を保持し続けない。原本のversioning、backup領域、プロバイダーの復元copyを含め最大35日の残存条件を検証する。

## DD-18. 受入・契約・負荷試験

### 18.1 要件との対応

FR-01〜29、BR-01〜36、NFR-01〜25、SC-01〜12、AT-01〜29の全131 IDをtraceability.csvへ対応付ける。APIパスがない非機能要件も、設定・Worker処理・DB制約・実機試験へ割り当てる。単にIDが書かれていることを機能完成の証拠としない。

| 試験群 | 対応する主なAT | 実装後に検証すること |
| --- | --- | --- |
| 抽出・根拠・日付 | AT-01〜08、10〜11 | 候補分離、元ページ、年・曜日・条件、0件と障害、入力上限 |
| 確定・家族・変更 | AT-03〜04、09、12〜19 | 未確定の遮断、子別完了、競合、招待、隔離、削除、所有者 |
| 外部出力・通知 | AT-21〜23 | ICS、OS受渡状態、通知再実行、送信直前の状態変更 |
| 安全・復旧・出力 | AT-16、18、20、24〜25 | 全経路の認可、命令文、本文なしログ、原本復元、出力、読み上げ |
| 課金・原価 | AT-26〜28 | 契約逆転、復元制限、月次枠、予約競合、取消・削除後通知 |
| 共有受信 | AT-29 | cold start、復帰、連打、複数file、PDF、取消、URLのみ |

### 18.2 追加の技術試験

- DB：複合FKで別家庭の子ども・候補・担当を拒否。sf_apiから任意DML不可、RLSで私有候補不可、sf_workerから任意SQL不可を確認する。
- 同時処理：同じ枠に3件同時受付、招待承諾が同時に5人目、所有権移転と削除、確認連打・同じ内容で別キーを競合させる。
- 非同期：外部応答前後のプロセス終了、120秒後の遅延応答、lease再取得、削除後の完了、Task二重配送、outbox記録後の送信失敗を注入する。
- メディア：URL発行後に退出・削除・期限超過し、60秒以内でも新たなcontent GETを拒否する。別利用者へのURL転送も拒否する。
- カレンダー：終日、複数日、UTC時刻、端末時差、終了未定、絵文字・日本語折返し、改行によるプロパティ注入を検証する。
- 削除：DB、Storage、thumbnail、OCR、候補、cache、export、backup再公開防止を別々に確認し、物理消去期限を計測する。
- 認証：期限内の古いJWTでもlogout後拒否。refreshのiatだけではrecent_authを発行しない。接続プールでactor設定が次要求へ漏れない。

### 18.3 品質・性能の測定

50文書で設計を調整し、未使用の100文書で公開前評価する。候補適合率・再現率90%以上、明記日付95%以上、金額98%以上、事前定義した曖昧・矛盾ケース100%検知を要件どおり測る。精度分母には未抽出を含め、都合のよい成功例だけで計算しない。

標準1ページ・3MB以内の50件以上について、upload-completeから候補表示までのp95を測る。正常経路、cold start、再試行、通信条件を分けて30秒目標を評価する。家族1,000項目の一覧は実機でp95 2秒目標を測る。今回の設計ファイル検証を、これらのアプリ性能・品質試験の実施済み結果として扱わない。

P0の需要検証は20家庭、2週目12家庭継続、週3文書中央値、訂正15秒中央値、5家庭の支払行動という原要件を維持する。11家庭等の中間結果は改善判断とし、機能が実装できたことだけでP2へ自動移行しない。

## DD-19. Codexへ渡す実装単位

| 順序 | 実装単位 | 完了の確認 |
| --- | --- | --- |
| 01 | monorepo、型、設定版、合成資料、契約lint | OpenAPI・schema・例の整合。実資料と秘密がない |
| 02 | DB migration、限定業務コマンド、認証・家庭・同意 | 家庭隔離、私有候補、logout、招待・owner不変条件 |
| 03 | upload、選択ページ、private原本、削除 | 上限・破損・未選択非送信・即時遮断 |
| 04 | outbox／Tasks／Worker／OCR・AI adapter | 最大3試行、lease、原価予約、削除後非復活 |
| 05 | SC-05〜07、候補編集、確定、一覧、ICS | 人の確認、重複防止、日付・根拠、P0主要AT |
| 06 | Expo、家族・子ども、チェックリスト、月表示 | P1実機、同時編集、退出・移転 |
| 07 | 通知、OSカレンダー、出力、accessibility | 到達表現、最新状態、読み上げ、復旧 |
| 08 | 課金、復元、原価監視、商用表示、共有受信PoC | P2 AT、原価と需要判断、段階的公開 |

各単位は別のレビュー可能な差分とし、要求された機能・該当試験を満たしてから次へ進める。DB書込ルーチン、契約adapter、OS実機確認を「UIが表示できた」ことで完了扱いにしない。元の全体工数350〜510時間の目安は保証値ではなく、今回追加した基盤・復旧の実装負荷を初期スパイクで再見積する。

## DD-20. 参照資料・設計上の残課題

確認日：2026年12月10日。要件の事業上の数値・料金・保存期間は原要件からの設計基準であり、下記サービスの実績値ではない。

| ID | 公式資料 | 設計への反映 |
| --- | --- | --- |
| PF-01 | [Cloud Run request timeout](https://cloud.google.com/run/docs/configuring/request-timeout) | HTTPの期限とアプリの中断・書込防止を分ける |
| PF-02 | [Cloud Run Service REST](https://cloud.google.com/run/docs/reference/rest/v2/projects.locations.services) | Workerの同時要求数とスケール上限を設定する |
| PF-03 | [Cloud Scheduler HTTP authentication](https://cloud.google.com/scheduler/docs/http-target-auth) | OIDCで内部処理を認証する |
| PF-04 | [Cloud TasksからCloud Runを実行](https://cloud.google.com/run/docs/triggering/using-tasks) | 即時配送、再配送、DBの冪等性を組み合わせる |
| PF-05 | [Supabase user sessions](https://supabase.com/docs/guides/auth/sessions) | session_id、存在、期限、アプリ失効を照合する |
| PF-06 | [Supabase database backups](https://supabase.com/docs/guides/platform/backups) | DBとは別に原本Storageをbackupする |
| PF-07 | [Vision document text detection](https://cloud.google.com/vision/docs/fulltext-annotations) | 原文と位置を持つOCRブロックを根拠にする |
| PF-08 | [Vision OCR language support](https://cloud.google.com/vision/docs/languages) | 日本語対応を確認し、精度は独自資料で評価する |
| PF-09 | [OpenAI Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs) | schema適合と意味検証、拒否・未完了の区別 |
| PF-10 | [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data) | store設定と事業者の保持条件を混同しない |
| PF-11 | [Expo Calendar](https://docs.expo.dev/versions/latest/sdk/calendar/) | OSへの受渡と保存確認を分ける |
| PF-12 | [Expo push FAQ](https://docs.expo.dev/push-notifications/faq/) | provider受付と本人への到達を分ける |
| PF-13 | [Expo Sharing](https://docs.expo.dev/versions/latest/sdk/sharing/) | 共有受信をSDK・実機PoCで判断する |
| PF-14 | [RFC 5545 iCalendar](https://www.rfc-editor.org/rfc/rfc5545.html) | 日付、排他的終了、改行・TEXTエスケープ |

要件の出所：[SchoolFlow 要件定義書 v1.0](https://chatgpt.com/library?file_id=libfile_fde3_f-eef62124f5b0819182017dcecc796ef0_363db57629788191b8eed677d5c85705&account_id=personal)。DBの制約・RLS・関数権限はschema.sqlの実装時に採用PostgreSQL版の公式資料で再確認する。

本書で未固定のものは、採用SDKと最低OS、OCR/AIの契約・モデル・地域・実費、課金事業者構成・SKU、会計記録保持、CPU・メモリ・接続上限、予算額、名称の権利確認である。いずれも具体的な試験・契約・計測が必要な選定事項として管理する。未選定の外部サービスが既に利用可能であるとは仮定しない。

設計レビューで新しい制約が判明したら、対応するFR／BR／NFRと決定記録を更新し、API型・DB・UI・試験を同時に改訂する。実装開始時は同梱契約ファイルを基準にし、簡略化のために人の確定、家庭隔離、削除、原価上限を後回しにしない。
