# SchoolFlow 決定記録

設計原本は維持する。以下はP0実装時の補足であり、認可、本人確認、利用枠、削除条件を緩和するものではない。未検証の運用条件は達成扱いにしない。

| ID | 関連要件/設計 | 判断と理由 | 検証/制約 |
|---|---|---|---|
| D-01 | 更新済み構築指示 | 作業/公開先はC:\制作データ\25_SchoolFlow\schoolflow、ShijimiWORKs-sudo/shijimiworks-SchoolFlow。旧24_GAMEと旧game002を変更しない | 指定変更後の独立SchoolFlow checkoutを使用 |
| D-02 | DD-19-01、API-01 | 設計契約をpackages/contracts/designへ未改変で収録。x-phaseとx-phase-extensionsを併読し、confirm=create、基本一覧のみをP0とする | P1のupdate_existing/子別variant/家族招待は開放しない |
| D-03 | NFR-01/02、DD-03/05 | localも実PostgreSQLを使用する。Windows native embedded PostgreSQL17と最小Auth shimを採用 | 実ロール/RLS/トランザクション試験可。Supabase実OTP/JWTサービス接続の検証とは区別 |
| D-04 | NFR-02、DD-03 | sf_apiはRLS SELECT＋限定EXECUTE、sf_workerは限定EXECUTE。sf_opsはNOLOGINの関数所有者 | 任意DML、Auth表SELECT、SET ROLE sf_ops拒否を専用LOGIN接続で試験 |
| D-05 | BR-19/28〜32、DD-04/12 | P0の短い業務transactionを共通advisory mutexで直列化し、別途家庭上限を検査する | 外部通信中はロックしない。規模拡大時に細粒度ロックへ移行。負荷目標達成の主張はしない |
| D-06 | FR-01/24、NFR-14/15 | Supabase JWT検証に加え現在session/not_after/30日絶対期限/失効/所属をDBで検査。OTP実施時刻のみrecent-proofに利用 | refreshのiatを再認証とみなさない。削除証明は本人/session/目的/対象/10分へ拘束 |
| D-07 | FR-02/27、BR-28〜32 | 事前参加許可はAuth subの運営registry。家庭作成と14日50文書150ページ付与を原子化しclaimを残す | 家庭削除・再作成で再付与しない。P1の家族招待とは別 |
| D-08 | FR-05〜07、NFR-09 | アップロードは同一origin認証API、rawはprivate保存。安全検査後に選択ページを画像へ正規化しEXIFを除去 | 外部へ送るのは選択画像/OCRのみ。原PDF/未選択ページは送信しない |
| D-09 | DD-06/14 | 解析開始前に選択を変更できる。開始後はrawを消すため選択変更は新規取込とする | 選択済み原本の安全性と未選択情報の最小保持を優先 |
| D-10 | FR-11/12、BR-07〜14 | OCR/AI adapterはlocalとliveを明示分離。localは生成した合成ファイルのhash許可リスト専用 | 任意uploadを解析したように固定結果を返さない。liveの不足設定は起動/処理エラー |
| D-11 | BR-03/07〜12、DD-07/08 | 不正なAI日付はraw_modelと原文を残しcanonical値をunknownへ。flags/issuesは契約8種類の明示ackへ写像 | 訂正後の有効日付または日付未定を本人確認。不正値を別日へ自動補正しない |
| D-12 | BR-01/02/05/19、NFR-05 | 原本・不変AI候補・編集下書き・確定項目を分離。version、冪等キー、業務キー、append-only確認receiptを併用 | 選択した編集値だけを一transactionで確定。保存済候補はAI同意撤回後も本人確認可 |
| D-13 | FR-19/20、BR-20〜23 | P0はICSのみ。終日はdateのまま、終了は排他的翌日。時刻付きの欠けた終了は出力時の本人補完または終日化 | snapshotだけの補完は元項目を変更しない。prepared/handed_off/unknownを区別しsavedは拒否 |
| D-14 | FR-27、NFR-24、DD-12 | 月次枠、日次開始数、外部原価を独立台帳にする。費用不明はunknownとして予約保持 | 最大3試行。取消/同意撤回でも発生原価を消さない。予算停止後の手入力・閲覧・削除を維持 |
| D-15 | FR-24、NFR-10〜14、DD-14 | ownerは家庭削除を先に行ってからaccount削除。両方に別目的recent-proofが必要 | 家庭owner不在と意図しない家庭全体削除を防ぐ。参加claim墓標は維持 |
| D-16 | NFR-11/14/20、DD-14/17 | 即時論理遮断→Storage/Auth消去→DB本文消去。完了後も35日期間は文書prefixの孤児を定期再掃引する | backup journal独立保存・復元演習は実運用ゲート。ローカルjournalを独立backupと呼ばない |
| D-17 | FR-29、NFR-08/25 | 計測は任意同意＋event UUID重複排除＋safe enum/数値propertiesのみ。自由文error_codeを拒否 | 抽出/確定等の成功数はDB commit由来。client自己申告を成果・売上指標に使わない |
| D-18 | NFR-16/17/21、AT-25 | Windowsブラウザーと320/390/430pxはWeb検証として記録する | iPhone/Android実機、読み上げ、実OCR精度、50件性能、20家庭需要検証は未実施 |
| D-19 | DD-06/17、NFR-07 | liveの不信入力parserはDocker network none/read-only/CPU・メモリ制限を要求。local parserは合成fixtureだけを処理 | Docker未導入環境では本番parser隔離を実証済みとしない |
| D-20 | API-01、FR-05/11、NFR-14、DD-05/07 | 原本OpenAPIは維持し、BFF statusのmode/CSRF/provider情報、文書のmanual_reanalysis_countを実装側の追加応答として返す。job取消/再試行はjob IDとjob versionを現在世代へ拘束する | 画面のモード識別と再解析回数表示に使用。P1操作を開放せず、job要求へ無関係な文書versionを補わないことで冪等再送を保持 |
| D-21 | モバイル確認版追加指示3〜5 | apps/mobileに本人用の合成サンプル専用アプリを追加。JS・PNG/JPEG/PDFと事前描画全ページを同梱し、更新サーバー・PC・Metro・通常DBを起動時依存にしない | P1全体/実資料解析の完成とは扱わない。最終判定は両OSの機内モード実機試験 |
| D-22 | 追加指示5/6 | expo-sqlite/kv-storeによる端末専用adapter、schemaVersion 2、version 1移行、直列化・receipt、破損案内・明示初期化を採用。P0家庭/利用枠から独立させる | デモを実環境へ自動移行しない。実サービスのcache/オフライン編集規則と保護保存の認定は変更しない |
| D-23 | 追加指示6/7 | Expo58.1.2/RN0.88.2/mobile React19.3.0、Web React19.3.1をそれぞれ固定。Metroのreactとreact/*をmobile解決先へ統一。純粋なactions/calendar/errorsのみ共通化 | Doctor19/20のReact重複1件を明示。両OS出力/source mapで解決先を確認し、無条件の全体downgradeを避ける |
| D-24 | 追加指示5/6/8 | 業務graphのNode/server/API依存・通信・任意資料入力・live切替を静的検査。updates無効、Android INTERNET等を除外。OS共有は同梱原本と確定ICSの送出だけ | framework内部の通信文字列だけで業務通信と判定しない。静的PASSと完成binary/実機PASSは区別 |
| D-25 | 追加指示8/9/12 | Android署名release APKとiPhone本人端末向けad hocを基本とし、本人用TestFlightは別store profile。EAS CLI28.2.0はnpxでapps/mobileから実行 | Expo未ログイン・実projectId/Apple資格/UDID/profile未確認を仮値で埋めない。Androidの同一署名鍵を保持し、将来EAS移管でも引き継ぐ |
| D-26 | 追加指示8/10/11 | .easignoreで秘密・ローカルDB/Storage・署名・試験出力を除外し、必要なpure shared code/assets/workspace manifestsを保持。source commit、build ID、配布/期限、本人試験をOS別に記録 | 実機未操作は未確認のまま記録。PC停止・機内モードcold start、強制終了後の保存、削除/resetを必須の本人受入とする |

現在の依存版はpackage-lock.jsonを正とする。一般的な環境差による再解決を避けるため、再開時はnpm.cmd ciを使用する。ローカルDBのWindows日本語パス制約はLOCALAPPDATA内のASCII junction経由でnative executableへ渡す。通常の作業/成果物パスは指定した日本語フォルダを維持する。


## 保護者向け端末内モードの追加判断（2026-12-11）

| ID | 判断 | 制限・根拠 |
|---|---|---|
| D-27 | parent-localを独立起動先にし、旧demoとP0を維持 | 新指示で実資料入力を許可。外部OCR/AI/DBへの入力経路は追加しない |
| D-28 | Android ML Kit日本語モデルをAPK同梱、iOSはApple Vision | 初回offline処理のためdownload版を避ける。SDK診断仕様と実APK通信観測を別途記録 |
| D-29 | OS鍵庫の鍵とAES-GCMで原本・文章・状態を保護 | backup/移行対象外。端末喪失時の復元なし。失敗時に空状態で上書きしない |
| D-30 | 日本語規則と根拠offsetで抽出し、人が確認して確定 | 大型端末AIなし。不明年を推測しない。読み取り精度と意味推定精度を区別 |
| D-31 | CalendarContract/EventKitで本人が選んだ書込可カレンダーへ登録 | Google OAuthアプリ/secretは不要。LINEは各人の外部表示への間接連携。トーク共有APIではない |
| D-32 | pendingを保存してからnative書込、結果不明の盲目的再送禁止 | OS providerの原子性と端末間同期の限界を明記。外部編集を自動採用/上書きしない |
| D-33 | iOSクラウドprovider自動取得を確実に避けるまでファイル選択を停止 | cameraと合成sampleは実装。Apple資格がなく署名・実機検証は未完了 |
| D-34 | APKを64bit Androidのarm64-v8a/x86_64向けにビルド | 32bit専用端末は対象外。対応OS/署名/同梱モデル/通信権限は実APKで照合 |
| D-35 | 配布APKをsource commitとSHA256で固定し、API30/36の全16フロー、保存/削除/破損、UID連続ログ、online IPv4/IPv6 counterを照合する | 監視中の切断・未到達・欠けたtestcaseは不合格。試験基盤の再実行も記録し、実機/他UID/Google同期の成功へ拡張しない |
| D-36 | 検証ログをcommit/pushしてからGitHub Pagesのparent-beta配下だけを公開する | APK/PDF/静的HTML/CSS/合成画面の12ファイルを許可。旧ルートデモを保持し、公開URLの全ファイルhashと実ダウンロードを再確認。main mergeなし |
