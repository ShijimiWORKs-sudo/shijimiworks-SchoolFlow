# DB運用と検証

## 適用と権限

`supabase/migrations/0001_reference_schema.sql` は設計の37表・複合FK・トリガー・RLSを初期migration化したもの。`0002_p0_commands.sql` がP0の限定業務処理、`0003_p0_editing.sql` がP0編集・カレンダー・状態参照、`0004_p0_authority_metrics.sql` が家庭削除・確認課題・同意計測・原価警告・中断uploadの追加境界、`0005_p0_send_fence.sql` が外部送信直前の予算停止検査と削除状態応答、`0006_p0_job_command_fence.sql` が取消・再試行のjob ID/版/現在世代拘束を実装する。P1/P2の表は構造を保持するが、業務書込関数と画面は提供しない。未改変の原本は `packages/contracts/design/contracts/schema.sql` に残す。

管理接続でmigrationを適用する。通常APIは `sf_api`、Workerは `sf_worker` の権限だけを持つ専用LOGINを使う。`sf_ops` はSECURITY DEFINER関数を所有するNOLOGINロールで、実行用LOGINへ所属を与えない。`sf` / `sf_private` はSupabase Data APIの公開schemaへ追加しない。ブラウザーにはDB接続文字列も管理キーも渡さない。

APIはJWT検証後、transaction内で `app.actor_id` / `app.session_id` を `set_config(..., true)` に設定する。これらの値自体は認証ではない。DBが現在のAuth session、30日絶対期限、provider not_after、失効台帳、利用者状態、所属を再検査する。Workerも保存時と各外部送信前に同じ現権限・同意版・処理世代・lease・120秒deadlineを確認する。

## P0のロック方式

P0では短い業務transactionを同じPostgreSQL transaction advisory lockで直列化する。家庭owner不在、二重予約、確定連打、削除と保存の競合を防ぐための初期実装判断である。Storage/OCR/AIの応答待ちはtransactionの外で行う。家庭別の同時上限は別にチェックし、upload2件、抽出2件を独立して制御する。

大規模化時には設計の予算→利用者→家庭→文書→期間枠→日次→job→候補/項目の細粒度ロックへ移行する。現在のテスト結果は20家庭の実利用負荷・精度・性能の実測を意味しない。

## 参加許可と設定

`sf_private.pilot_admissions` は運営管理のAuth sub許可台帳。メール認証だけでは参加できない。実参加者の値はGitへ入れない。ローカルseedは `example.invalid` の架空利用者だけを許可する。

初回家庭作成と同時に14日・50文書・150ページを付与し、profileとadmissionのclaimを記録する。削除後も最小claim墓標を保持し、自動再付与を防ぐ。期間を延長する場合は運営判断を監査記録に残し、利用者の家庭再作成を延長手段にしない。

`sf_private.runtime_settings` は管理者のみ変更できる。provider_config_versionは同意内容と一致させる。処理先・地域・保持条件が変わった場合は設定版を進め、同意の更新を必要とする。estimate_per_page_microsはOCRとAIの入力/出力上限・換算率・安全余裕を含む試行上限見積であり、実際の請求を保証する上限ではない。price_config_versionを予約ごとに保存する。

月次の `sf.service_budgets` は初回予約時に設定から作成する。進行中の月次予算を止める場合は管理者が該当期間行の `ai_enabled=false` にする。停止しても閲覧、手入力、確定、削除を妨げない。設定行のbudget_microsを変えても既存月次行を自動リセットしない。

## 費用の照合

`sf.usage_periods` は利用者の文書/ページ枠、`sf.daily_attempt_counters` は外部処理開始回数、`sf.cost_reservations` は実費/未確定費用を保持する。相互に代用しない。取消や失敗で利用枠を返しても、外部開始済みの費用を消さない。

通信断などで実費が不明ならstate=unknownのまま予約を予算へ加算する。providerのusageまたは請求と照合した管理経路から、限定Worker関数 `sf_private.settle_cost(job_id, attempt_no, actual_micros, metadata)` で精算する。未確認の費用を0として解放しない。metadataはトークン数、ページ数、通貨、金額だけを許可し、原文・名前・認証情報を入れない。

## 消去と復元

削除要求は文書/家庭/利用者の世代を進め、即時参照遮断、利用枠解放、ジョブ取消、deletion queue作成を一transactionで行う。原本のみの削除では確定項目と最小根拠を残す。Storageの物理消去に失敗した場合は完了と表示しない。

Workerは記録されたStorage keyと文書prefixの孤児データを消去し、アカウント削除ではAuth providerの利用者を削除してから `purge_targets` を実行する。DB内のOCR・候補・編集下書き・対象項目の履歴・カレンダーsnapshotも消去する。最小業務識別子と参加claimは再作成防止のための墓標として残る。

Schedulerからmaintenanceを継続実行する。未完了取込24時間、未確定資料7日、初回確定原本30日、確定項目24暦月、監査/変更履歴/同意計測90日の期限を回収する。物理消去の期限は明示削除から24時間、backup残存上限35日。バックアップの削除journal別系統保存と復元前再適用は、実クラウド環境で接続・運用試験を行ってから実資料を投入する。

## 再実行できる検証

SchoolFlowルートで `npm.cmd run test:db` を実行する。SF_ADMIN_DATABASE_URLのサーバーに一意な `sf_test_...` DBを作り、全migrationを初期適用する。通常DBの内容を削除しない。sf_api_login / sf_worker_login / sf_auth_loginという実LOGINで接続し、終了時は作成した使い捨てDBだけを削除する。

Windows native PostgreSQL17で20件PASS（親テスト含む）。範囲は、認証と参加許可、owner整合、実ロールのDML禁止、RLS家庭隔離、複合FK、不変フィールド、確定冪等、uploadと抽出の並列制限、期間枠競合、日次試行数、3試行上限、0候補、初回手動再解析無料と追加承認、同意撤回、遅延応答、lease回収、費用unknown、予算停止、原本削除、24時間/7日/30日/24暦月の保持期限回収、完了墓標の再走査、再認証、ログアウト後の旧session拒否、古いjob取消/再試行の拒否。Auth shimによる検証はSupabase実サービスのJWT/OTP/管理削除試験を代替しない。
