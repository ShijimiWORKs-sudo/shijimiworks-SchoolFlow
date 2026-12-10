# P0 DBコマンド契約

全コマンドは `sf_private` schema。APIは検証済みの `app.actor_id` / `app.session_id` を同一transactionの `set_config(...,true)` に設定する。現在のAuth session、30日上限、失効、所属をDBで再検査する。`sf_api` はRLS読取と以下の限定関数のみ。workerは以下のworker関数のみ。任意SQL/DMLを渡す入口はない。

APIコマンドは引数1つのJSONB、結果JSONB。共通 `idempotency_key` はUUID。通常の更新系は `expected_version` 必須。job取消・job再試行は対象jobの `expected_job_version` を使い、documentの `expected_version` は渡さない。エラーは `SF_<code>` のメッセージで `AUTH_REQUIRED/FORBIDDEN/NOT_FOUND/VERSION_REQUIRED/VERSION_CONFLICT/IDEMPOTENCY_CONFLICT/LIMIT_*/BUDGET_STOP/INVALID_INPUT/CONSENT_REQUIRED` 等。

| 関数 | 入力 |
|---|---|
| bootstrap_profile | display_name, terms_version, privacy_version |
| create_household | name, timezone, idempotency_key |
| update_profile | display_name,expected_version,idempotency_key |
| update_consent | purpose, accepted, notice_version, provider_config_version, expected_version（bootstrapで未同意version1を初期化）, idempotency_key |
| register_document | household_id, client_document_key, title, files:[{file_key:UUID,expected_bytes,mime_type}], selected_pages:[{file_key,source_page_number,rotation}], idempotency_key |
| claim_upload | document_id,file_key |
| finalize_upload | document_id,file_key,lease_token,sha256,received_bytes |
| set_page_selections | document_id,expected_version,selected_pages:[{file_key,source_page_number,rotation}],idempotency_key |
| update_document_metadata | document_id,expected_version,title,issuer,issue_date,idempotency_key |
| request_extraction（文書から開始・再解析） | document_id,expected_version,request_key:UUID,idempotency_key,additional_usage_accepted。job_id/expected_job_versionは省略 |
| request_extraction（job再試行） | document_id,job_id,expected_job_version,request_key:UUID,idempotency_key,additional_usage_accepted。document expected_versionは省略 |
| cancel_extraction | document_id,job_id,expected_job_version,idempotency_key。document expected_versionは省略。SQLの返値はdocument、HTTPは対象jobを再取得してJobとして返す |
| confirm_candidates | document_id,expected_version,share_original_accepted:true,idempotency_key,selections:[{candidate_id,expected_version,client_item_key,operation:'create',payload:ItemInput}] |
| create_manual_item | household_id,client_item_key,idempotency_key,payload:ItemInput |
| update_candidate | candidate_id,expected_version,value:ItemInput,draft_variants:[],idempotency_key |
| create_manual_candidate | document_id,client_candidate_key,value:ItemInput,evidence:[],idempotency_key |
| discard_candidate | candidate_id,expected_version,idempotency_key |
| update_item | item_id,expected_version,idempotency_key,payload:ItemInput（全業務フィールド） |
| recent_proof | purpose:'delete_account'/'delete_household',target_id:actor/household UUID（検証済みJWT amr時刻をapp.authenticated_atにセット）。返値{id,expires_at} |
| request_deletion | scope:'original'/'document_and_items'/'item'/'household'/'account',target_id,expected_version,idempotency_key,recent_proof（家庭/account必須） |
| logout_session | {} |
| record_analytics | event（P0許可名）,event_id:UUID,occurred_at,properties（許可enum/件数/時間のみ）。成果イベントのclient申告はdrop、DB commit由来で記録 |
| prepare_calendar_export | item_id,expected_version,idempotency_key,mode:'ics',platform,options:CalendarOptions,acknowledge_duplicate_possible |
| record_calendar_result | export_id,expected_version,result:handed_off/cancelled/unknown,idempotency_key |
| get_deletion_status | deletion_id（要求者だけに安全な状態を返す） |
| usage_snapshot | household_id（原価明細を含まない現在の利用枠） |

0006のjob契約では、HTTPのIf-Match値を `expected_job_version` としてそのまま渡す。HTTP側で現在job版との先行比較や最新document版の再取得を行わない。同じHTTP要求の再送でSQL引数が変わることを防ぐ。DBは同じ業務ロック内で現在認証・文書アクセスを検査し、同一idempotency_key/bodyの記録があれば再実行せず返す。未処理要求だけ、jobのdocument_id、current_generationとの一致、job版を検査する。旧世代・旧版はVERSION_CONFLICT、別文書のjobはNOT_FOUND。再試行は現世代のfailed/cancelledから新jobを作り、取消はqueued/running/retry_waitを対象jobだけ停止する。現世代の終端jobへの再取消は無変更成功。同一キーの取消再送は新世代が始まった後でも新jobを停止しない。

ItemInputは参考DDLのsnake_case業務フィールド（type,scope[household/unassigned],title,description,date_mode,date_expression,due_date,due_time,start_date,end_date,start_at,end_at,timezone,required_on,prepare_on,amount_jpy,amount_basis,payment_method_note,condition_text,status,acknowledged_issues）。unknown日付は `date_unknown`、unassigned対象は `scope_unassigned`、条件付きは `conditional_item`、準備日逆転は `prepare_after_required` をacknowledged_issuesへ明示。候補の元payload.inference_flagsとissues[].codeはOpenAPIの8つのAcknowledgementsへ写像して本人承認を検査する。不正日付・曜日不一致・日付逆転・相対基準不足は同じ日付のcheckbox承認だけでは確定できず、日付の修正またはunknownを要求する。原文根拠は候補payload.evidenceから最大500文字で保存。P0はoperation:create、variant:sharedだけ。

取込受付時のselected_pagesは空配列可。全ファイル受領後のset_page_selectionsで選択し、解析受付には1〜5ページ必須。一度解析を開始した資料は未選択rawを消去するため選択変更不可。別選択は新規取込で行う。uploadのfile_keyは業務識別子、実Storage keyは新leaseごとにraw/document/lease UUIDへ変える。古い書込完了・cleanupが新しいオブジェクトへ触れないよう分離する。

prepare_calendar_exportはOpenAPI CalendarPreview形式のsnapshotを返す。終日のend_date_exclusiveは翌日、終了補完値はsnapshotにだけ保存する。出力はpreparedで始まり、ICSのsaved/save_confirmedは受け付けない。

worker関数:

| 関数 | 結果/意味 |
|---|---|
| claim_attempt(job UUID) | null またはjob fields + lease_token + document + pages |
| validate_attempt(job UUID,lease UUID) | 同じjob snapshot。現session・同意・世代・lease・期限を再検査 |
| validate_external_send(job UUID,lease UUID) | validate_attemptに加え当該試行の予算停止を検査。各外部送信直前専用、既に得た応答の保存はvalidate_attempt |
| store_normalized_pages(job,lease,pages JSONB,content_sha TEXT,selection_sha TEXT) | pages:{page_number,source_page_number,source_page_count?,object_key,thumbnail_key?,media_type,width_px,height_px,rotation,sha256} |
| mark_raw_purged(job,lease) | 物理消去成功後にraw object_keyを除去 |
| start_external_attempt(job,lease) | 日次試行とattempt_count加算、原価予約確認 |
| settle_cost(job UUID,attempt INT,actual_micros BIGINT nullable,metadata JSONB) | staleでも費用精算。nullはunknownで予約保持 |
| finish_attempt(job,lease,result JSONB) | result_kind:candidates/no_candidates/unreadable,candidates:[payload],pages?:[{page_number,ocr_text,ocr_blocks}] |
| fail_attempt(job,lease,error TEXT,retryable BOOL) | 最大3試行。終了時利用枠返還、外部開始済原価は維持 |
| claim_outbox() | 最大20イベント配列、lease_token付き |
| ack_outbox(id UUID,lease UUID,delivered BOOL) | 配送済/再配送 |
| maintenance() | lease失効回収、放置upload/資料/原本保持期限、計測/監査期限 |
| list_deletions() | 最大20件。targets.object_keysとdocument_idsのprefixを消去。accountはauth_user_idを管理削除してからpurge_targets。完了済も35日以内は1時間ごと再掃引 |
| purge_targets(id UUID) | DB内の原文/候補/個人情報物理消去、確定項目はscope次第で保持 |

`sf_private.runtime_settings` は運用管理者のみ設定可。provider_config_version、price_config_version、estimate_per_page_micros（試行上限見積）、daily_attempt_limit、budget_microsを保持する。サービス月次予算は原価と予約を別管理する。

ローカルAuth shimは別途作成する `auth.users(id UUID PRIMARY KEY,email TEXT,email_confirmed_at TIMESTAMPTZ)` と `auth.sessions(id UUID PRIMARY KEY,user_id UUID REFERENCES auth.users,created_at TIMESTAMPTZ,not_after TIMESTAMPTZ)` が必要。sf_auth専用ロールが既知の合成利用者だけのsessionを作る。実接続ではSupabase Auth所有の同名tableを使用しshimは実行しない。`anon`/`authenticated` roleはローカルでだけshimが用意する。

実行検証: `npm.cmd run test:db` はSF_ADMIN_DATABASE_URLのサーバーへ一意な使い捨てDBを作り、全migrationを初期適用。sf_api_login/sf_worker_login/sf_auth_loginの実接続で認可・DML禁止・並列予約・取消・削除・再試行を確認し、作成したDBだけを削除する。20件（親テスト含む）がWindows native PostgreSQL17でPASS。旧jobの取消・再試行拒否、同一キー再送時の新世代非変更も含む。ローカルAuth shimの成功はSupabase実サービス結合確認を意味しない。
