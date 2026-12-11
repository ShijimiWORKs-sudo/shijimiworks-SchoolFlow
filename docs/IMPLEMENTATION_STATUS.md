# SchoolFlow 実装・検証状況

## 一般保護者向け端末内テスト版（2026-12-11）

`work/schoolflow-parent-beta` で v0.2.0 / Android build 3 の署名APKを完成し、API30/36各16フローと公開前ゲートに合格しました。GitHub Pagesでの配布と公開後の12ファイル照合も完了しています。前工程の合成資料専用UIは `DemoApp.tsx` に残し、起動先を保護者向け画面へ変更しました。ML Kit日本語同梱モデル、暗号化された原本・読み取り文章・修正履歴、原文と画像の照合、端末カレンダーの登録・更新・削除確認を実装しています。P0 Web/API/Worker/通常DBの実装は変更していません。

現時点の配布判定、署名APK、通信試験、OS別の未検証条件は [PARENT_BETA_BUILD_REPORT.md](PARENT_BETA_BUILD_REPORT.md) と [PARENT_BETA_TEST_RESULTS.md](PARENT_BETA_TEST_RESULTS.md) を正とします。端末での登録成功を家族・Google・LINE同期成功とは扱いません。AndroidとiPhoneを使う予定ですが、Google共有カレンダーは未設定です。Androidは別のテスターへ依頼するため、機種・OS版は未確認です。



## モバイル確認版（2026-12-10追記）

`work/schoolflow-mobile-preview` で既存P0コミット `3da5b54d95d57cb57d0d055ac6786d71a21d46b9` を引き継ぎ、`apps/mobile` にExpoの合成サンプル専用アプリを追加しています。日本語の根拠・訂正・選択確定・一覧・手入力・端末内永続化・削除・初期化・ICS共有を実装。P0 API/通常DBには接続しません。

単体24件、既存P0単体30件、型検査・lint・Web buildが成功。両OS JS/asset出力と署名済みAndroid release APKの生成・検証が成功。Androidエミュレータの通常/130%文字サイズでは機内モードの起動・保存・強制終了後の保持・削除・初期化・共有がPASS。iOSはExpo未ログインのため署名ビルド未完了、本人実機は両OS未検証です。Expo DoctorはReact版の意図的な重複1件を残す19/20、現在の依存監査はmoderate3/high0/critical0です。

最新のOS別状態・導入先は [MOBILE_BUILD_REPORT.md](MOBILE_BUILD_REPORT.md)、試験は [MOBILE_TEST_RESULTS.md](MOBILE_TEST_RESULTS.md)。今回をP1全体の完成とは扱いません。以下は引継ぎ時点のP0記録です。

## P0の実装・検証記録

確認日: 2026年12月10日（日本時間）。対象: DD-19 01〜05、招待制スマホWeb。

**合成資料専用のローカル経路を実装し、実PostgreSQL・独立Worker・Windows Chromiumで確認しました。実サービス結合、実資料の抽出精度、実機OS、需要検証は未実施です。** 本番公開や有料契約は行っていません。

## 場所とGit

- 作業/Git/実装ルート: `C:\制作データ\25_SchoolFlow\schoolflow`
- 設計原本: `C:\制作データ\25_SchoolFlow\SchoolFlow_Design_v1.0`
- ZIPは発見せず、展開済み資料を使用。原本manifest28ファイル一致、原本未改変。
- remote: `https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow`
- branch: `work/schoolflow-p0`。開始時空のため無関係な祖先履歴なし。mainへのmergeなし。
- コミットとpushの最終結果はGit履歴と作業完了報告に記録。

## 実装単位

| 単位 | 実装状況 | 検証 |
|---|---|---|
| 01 基盤・契約 | npm monorepo、共通日付/ICS、設定検証、合成fixture、契約コピー、lockfile | manifest・契約チェック・型検査 |
| 02 DB・認証・家庭・同意 | 6 migration、限定コマンド、RLS、Supabase OTP/JWT adapter、local Auth shim、単独家庭、admission claim、session失効 | 実DBの初期適用・専用LOGIN・並列処理 |
| 03 取込・原本・削除 | 認証付きstream、上限/形式検査、PDF選択/回転、private保存、即時遮断、物理削除 | JPEG/PNG/PDF、破損/暗号化/上限、原本削除後URL拒否 |
| 04 非同期・AI | outbox、Worker、Tasks/Scheduler adapter、fixture/実接続adapter、枠/原価/予算、lease・世代・最大3試行 | 二重配送、取消/撤回/削除競合、遅延費用、期限・回収 |
| 05 画面・一連操作 | 日本語Web、根拠表示/修正/選択確定、一覧、手入力、ICS、再解析、同意/削除/利用量、計測 | 実HTTPとPlaywright一連操作、スマホ幅、build |

保存済みAI候補の確認には外部再送を伴わず、同意撤回後も本人確認を継続できます。新規解析の同意・現在session・所属・世代・leaseは外部送信前と保存前に再検査します。再解析は確定済み項目を上書きしません。P0のconfirmはcreateのみです。

P0の有限枠は初回14日50文書/150ページ、未完了upload2件、抽出job2件、外部開始日次20回です。家庭再作成で再付与しません。利用枠と費用は別台帳、unknown費用は予約を残します。予算停止後も閲覧・手入力・削除は利用できます。

## 実行結果

Windows PowerShell、日本語パス、Node24.21.0/npm11.19.0/Python3.12.0、native PostgreSQL17.12、Playwright1.65.2 Chromiumで実行しました。

| コマンド・範囲 | 結果 |
|---|---|
| 原本manifest | 28/28一致 |
| npm.cmd run contracts | PASS（67パス、81操作、45schema、原対応表131行） |
| npm.cmd run lint / typecheck | PASS |
| npm.cmd run build | PASS（Next.js production build） |
| production起動 | PASS（next start、HTTP 200、/v1/status=operational） |
| npm.cmd test | 30/30 PASS（日付/ICS5＋取込/Worker25） |
| npm.cmd run test:db | 20/20 PASS（親testを含む。毎回使い捨てDBへ初期適用） |
| npm.cmd run test:api | 8/8 PASS（親testを含む。HTTP security 6＋隔離DBで家庭/アカウント削除1＋Scheduler障害応答1） |
| npm.cmd run test:e2e | 3/3 PASS（実Web/DB/Worker） |
| npm依存監査 | インストール時0 vulnerabilities。将来の脆弱性を保証しない |

主な確認内容:

- 別家庭のDB/API/候補/原本/ICS/削除アクセス拒否、任意DML/権限昇格拒否、logout後の旧cookie拒否。
- 未確定候補は確定一覧とICSへ出ず、修正・選択した候補だけ確定。4候補中2件の訂正選択を実DBで検証。
- JPEG/PNG、3ページPDFの3→1選択と90度回転、10ページPDFの2/5/10だけ描画。20MB/25MP/50ページ/選択5ページ、偽装/破損/暗号化拒否。
- 不正日付の原文保持、推定・根拠不一致、正常0件/読取困難/拒否/JSON不正/通信失敗の区別。
- 確定連打、再送、二重配送、並列枠予約、古いjob取消/再試行の世代拘束、lease回収、取消/同意撤回/削除後の遅延応答破棄。
- 原本削除後の確定項目と最小根拠保持、古い原本URL404。保持期限回収・削除済みprefixの再掃引。
- 使い捨てDBで家庭削除→アカウント削除を実BFF/Workerへ通し、原本・孤児ファイル・Auth利用者/sessionの物理消去、旧cookie拒否、別利用者の保持を確認。
- 別WorkerプロセスでDB障害時のScheduler要求が503になり、未認証要求が401、local即時配送が202になることを確認。回収完了前の成功応答を防ぐ。
- ICS終日/複数日/UTC/JST、日本語/絵文字75octet折返し、改行注入防止。保存成功を断定しない表示。
- 320/390/430/1280px、キーボード操作、暗号化オフライン一覧、通信断で編集保持/送信停止、再接続時再取得。
- 保持期限31日前非表示/30日前案内、確定内容と最小根拠のテキスト出力。

## adapterと未実施事項

| 要素 | 現在確認した経路 | 未実施・前提 |
|---|---|---|
| 認証 | fixed synthetic identity＋実DB session/失効 | SupabaseメールOTP・JWKS・refresh実接続、一般signup制限、参加者登録 |
| DB | native PostgreSQL、Supabase互換auth shim、実ロール | 採用Supabaseプロジェクトのauth schema/接続制限で再検証 |
| Storage | private filesystem、Supabase REST transport試験 | 実bucket/private/versioning無効・管理削除・権限設定 |
| OCR/AI | SHA-256許可fixture、実adapterの設定不足拒否/異常系 | Vision/OpenAI認証、モデル/地域/保持条件、同意、実精度・実費 |
| Tasks/Scheduler | local即時outbox配送＋1分回収 | Cloud Tasks/Run/Scheduler OIDC/IAM・障害結合 |
| 安全parser | 別processで時間/heap制限 | live Docker隔離の実行。Cloud Run内Docker不可のため隔離ホスト/サービス準備 |
| 削除/backup | local即時遮断・物理削除・削除の最小journal | 独立耐久保存先は未設定。journal自動再適用・失効/撤回の独立journal・復元公開ゲート自動化は未実装。実backup復元・35日消去も未検証 |
| 端末・品質 | Windows Chromium可変幅 | iPhone/Android実機、実測精度/性能/負荷、20家庭需要・価格仮説 |

実接続確認済みの外部アプリサービスはありません。GitHubへのコード反映と、アプリの外部サービス結合は別です。テストに実学校資料・児童の個人情報は使用していません。

GitHub ActionsでもWindowsの新規環境から依存導入・契約・lint・型検査・単体・migration・実DB・buildが成功しました（[run 3](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48469449315)）。E2E成果物は `test-results/artifacts` と `test-results/browser-report` に出力します。

反復試験で通常の検証利用者が20回/日の上限に達したため、API/E2Eの標準コマンドを実行ごとの使い捨てDB・別ポートのproduction Web/Workerへ隔離しました。通常家庭の台帳をリセットせず、有限枠の条件を維持します。通常環境のAは今回の試験で日次上限に達しているため、同日中の画面確認ではBを使用できます。

## 残る条件と引継ぎ

実資料投入前には、[OPERATIONS.md](OPERATIONS.md) の認証・地域・保持/学習条件・同意・隔離decoder・private Storage・削除/独立backupゲートを満たしてください。実サービスの秘密値は未設定です。P0の実家庭への提供判定は、この接続/復旧/品質確認を終えてから行います。

P1はExpo iPhone/Android、複数児童・家族招待/共有・担当・チェックリスト、HEIC、月表示、update_existing、OS通知/カレンダー、家庭JSON/CSV。P2は課金/購入復元、共有メニュー受信、商用運用、ストア公開です。詳細は[IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md)を参照してください。

実測なしに、20家庭での需要、抽出精度、p95性能、採算や価格の仮説を達成扱いにしていません。
