# P0運用・実接続・復旧

開発起動は[SETUP_WINDOWS.md](SETUP_WINDOWS.md)、DBコマンドは[DB_COMMANDS.md](DB_COMMANDS.md)、詳細なDB権限/台帳は[DB_OPERATIONS.md](DB_OPERATIONS.md)を参照する。ここにあるlive手順は運用設計と設定手順であり、実サービス結合試験の実施報告ではない。

## モードと実資料の投入条件

`SF_MODE=local` は合成fixture専用。メール送信、実OCR、実AIを行わない。任意の学校資料をlocalに入れても解析済みの固定結果へ置き換えない。`SF_MODE=live` はSupabase Auth/private Storage、Google Cloud Vision、OpenAI Responses、Cloud Tasks/Schedulerを使用し、必要設定がない場合は明示エラーとする。

実資料を使う前に、参加許可Auth sub、処理先、OCR/AIモデル、地域、外部保持・学習条件、同意文版、削除期限、運用者と問い合わせ先を確定する。`provider_config_version` と同意の `provider_config_version` が一致することを確認する。新規有料契約や本番公開はこの実装作業では行わない。

## liveプロビジョニング順序

1. 専用Supabase検証projectを作り、一般signupを制限する。メールOTP配信と、期限/失効を含むAuth sessionの読取を確認する。sf/sf_privateをData APIへ公開しない。
2. migration管理接続で全migrationを初期適用する。sf_api/sf_worker/sf_authの権限を持つ別LOGINを用意し、管理接続とservice keyを通常API接続に流用しない。秘密はsecret管理へ置く。
3. private Storage bucket、上書き禁止、server-onlyアクセスを設定する。versioning/soft deleteが有効なbucketを物理消去済みと扱わないよう、専用bucketはversioning未使用にする。adapterはpublic bucketとENABLED/SUSPENDEDのversioningを拒否する。署名URLを利用者へ返さず、取得のたびに認証APIで現所属/削除世代/期限を確認する。削除操作の扱いは[Supabase公式資料](https://supabase.com/docs/guides/storage/management/delete-objects)も確認する。
4. runtime_settings、許可registry、OCR/AI単価・USD/JPY換算設定版、月次予算を設定する。provider/region/modelは環境設定から読む。実費上限は請求額を厳密に保証するものではない。
5. Workerを独立起動し、Cloud TasksとSchedulerからだけ到達させる。OIDC audienceとservice accountを検証する。HTTP180秒、attempt120秒、lease150秒、初回含む最大3試行を維持する。
6. `services/worker/decoder.Dockerfile` の安全parser imageをビルドする。network none/read-only/512MB/1CPUの境界を実際に試験する。localの子process heap/time制限をOS隔離の検証と取り違えない。
7. 1分周期でoutbox/lease/削除/保持期限の回収を実行する。通常の解析は受付commit後すぐ配送し、Schedulerだけへ依存させない。Cloud Tasks配送障害でもoutboxを消さない。

Schedulerの `/tasks/maintenance` は回収処理の完了後に200を返し、DB等の上位障害時は503を返す。HTTP応答後にCPUが止まるホストでも、回収処理を応答後の非同期作業へ逃がさない。localの即時 `/dispatch` だけは202を返す。

現在のlive decoderはDocker daemonを呼び出す構成なので、そのままCloud Runのコンテナー内では実行できない。制限付きparserを動かせる専用ホスト、または認証された隔離parserサービスへの置換と結合試験を用意してからliveを有効にする。

## 原価と停止

service_budgetsのspentとreserved、cost_reservationsのreserved/unknownを合計して判断する。runtime_settingsの設定変更は既存月次台帳をリセットしない。管理者が該当月のai_enabled=falseにすると新規外部処理を止める。既存閲覧・手入力・確定・削除を維持する。

日次開始数は外部pipeline開始時だけ加算する。配送重複、入力検査失敗は加算せず、外部開始後の失敗/取消/再試行は残す。利用者の文書/ページ枠を返すことと、外部請求が発生しなかったことを同一視しない。

複数ページの途中で予算停止した場合も、次のOCR/AI送信直前にvalidate_external_sendが拒否する。停止前に既に取得した正常応答は、同意/session/所属/世代/leaseが引き続き有効なら保存できる。原価精算は結果保存とは独立し、遅延した応答でも実費を記録する。

費用不明の予約はunknownのまま保持する。provider usageまたは請求と照合した後、限定Worker関数 `sf_private.settle_cost(job_id, attempt_no, actual_micros, metadata)` で精算する。actual_microsは整数microJPY。metadataは安全な数量/通貨のみ。照合根拠はアクセス制限された運用記録に残し、一般ログへ金額や資料本文を書かない。

live adapterの自動精算はprovider usageと設定単価・為替換算率による見積であり、最終請求額との照合は別の運用作業となる。

80%到達時は月次一回のbudget_warning outboxを作り、Workerが実金額を含まない構造警告を出す。実運用のログ監視通知先、停止後の担当者/再開基準を設定し、警告配送と停止を接続試験する。ローカル警告の生成だけを運用担当者への到達確認としない。

## 削除・保持・監視

削除APIが成功した時点で新規アクセスを遮断する。原本のみの削除では確定項目と最小根拠を残す。関連項目も対象にする場合は、履歴/根拠/外部出力snapshotを含めて消す。account削除は先にowner家庭を削除し、それぞれ10分以内の認証証明と確認を要求する。

Workerはminimal journalを書き、Storageの記録済みkeyと対象文書prefix内の孤児を消去する。accountではAuth利用者の管理削除も完了してからDB本文/個人表示を消す。not foundは冪等成功とし、権限不足・通信失敗は未完了として再試行する。遅延writeの孤児対策として完了済み文書prefixも35日の期間内に定期再掃引する。

監視対象は、12時間以上未完了の削除、20時間超の優先対応、24時間期限違反、35日backup期限、unknown費用、outbox滞留、expired lease、provider拒否/障害。個人情報を含まない件数・状態・opaque IDだけを記録する。DB入力エラーにも入力値が含まれ得るため、message/stackをそのまま一般ログへ送らない。

保持基準はraw取込24時間、未確定7日、初回確定原本/OCR/候補30日、確定項目24暦月、履歴/監査90日、運用ログ14日。外部OCR/AI側の保持はアプリ内削除と別条件として説明する。確定項目の詳細には、APIのretention_untilが30日以内になったとき、通知設定に依存せず削除予定日時と保存案内を表示する。案内から確定内容・最小根拠抜粋をUTF-8テキストで受け取れ、日付のある項目はICSも出力できる。端末に渡したコピーの保存・削除は利用者が管理する。Playwrightで31日前の非表示、30日前の表示、テキスト出力内容を確認する。外部alert配信は未接続であり、実資料運用前に接続・配信確認を行う。

## backup復元の公開ゲート

ローカルjournal保存先が作業DBと同じPCにあるだけでは独立backupにならない。本番では最小削除journalを通常DB/Storage backupと別系統へ耐久保存する。秘密・原文・子ども名をjournalへ複製しない。backupの残存期間とjournalの保存期間を一致させ、対応backup消去後は不要なjournalを消す。

復元は次の順序を守る。

1. 読取API、Worker外部送信、queue配送を停止した隔離環境へDBとStorage両方を復元する。
2. 最新の独立journalを取得し、復元時点以降の削除/失効/同意撤回を再適用する。epochとjob fencingを進め、復元されたoutboxから外部送信しない。
3. tombstone対象のStorage prefix、OCR、候補、項目/履歴、出力snapshot、Auth状態を照合・消去する。
4. 旧media token、旧session、別家庭ID、遅延Worker応答、削除前の出力の再取得を試験し、拒否を確認する。
5. 未完了削除・journal不一致がないことを運用者が確認してから公開を再開する。RPO24時間/RTO48時間は復元演習で測り、未測定を達成扱いにしない。

現在のコードが出力するのは削除の最小journalである。クラウドbackupへjournalを自動再適用する処理、失効・同意撤回の独立journal、復元公開ゲートの自動化は未実装。採用クラウド環境と独立保存先を確定してから実装・復元演習を行うP0の残課題であり、実資料投入/本番公開前の必須作業として残す。
