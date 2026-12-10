# 本人のiPhone・Androidへの導入と受入確認

この版は合成サンプル専用・クラウド未接続です。インストール後はPC、Metro、P0のWeb/Worker/PostgreSQLを必要としない構成ですが、実機の最終判定は以下の手順を両OSで実行して記録します。

## OS別の取得先

| OS | 開く場所 | 現在の扱い |
|---|---|---|
| Android | [MOBILE_BUILD_REPORTのAndroid成果物](MOBILE_BUILD_REPORT.md#android) に記録する署名済みrelease APKの取得URL | 署名済みrelease APKの生成・検証PASS。[取得ZIP](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48574022335/artifacts/16417059411)を展開しAPKを開く。本人実機は未確認 |
| iPhone | [MOBILE_BUILD_REPORTのiPhone成果物](MOBILE_BUILD_REPORT.md#iphone) に記録する本人端末向けad hoc導入URL、または本人用TestFlight導入先 | Expo未ログイン、実projectId・Apple資格・UDID反映・署名未確認。導入URLは未発行 |

上記のURLが未記入なら、そのOSはまだ本人が導入できる状態と判定しません。最終の取得URL、build ID、ソースコミット、署名方式、有効期限はbuild reportへ記録します。APKとiPhone導入先を取り違えないでください。

## Androidに入れる

1. build reportのAndroid欄で、対象コミット、release APK、署名検証、ファイルのSHA-256を確認します。
2. 本人のAndroidでAPK取得URLを開き、ダウンロードします。GitHub Actions artifactがZIPの場合は展開して中のAPKを開きます。GitHubのログインが必要な取得先では本人のアカウントを使います。
3. Androidの案内に従い、そのファイルを開いたブラウザーまたはファイルアプリについてインストールを許可します。
4. SchoolFlowをインストールし、ホーム画面のアイコンから開きます。「合成サンプル専用」「クラウド未接続」が表示されることを確認します。
5. インストール操作と初回表示だけで合格にせず、下のPC停止・機内モード試験へ進みます。

更新版は同じ署名鍵のAPKを使います。署名が異なるために上書きできない場合、保存したデモを残したい端末で即座にアンインストールせず、ビルド元と署名を確認します。

## iPhoneに入れる

1. 本人がExpo/Appleの準備を完了し、今回のprofileへ対象iPhoneが含まれたことをbuild reportで確認します。端末登録だけやIPA作成だけでは導入可能と断定しません。
2. 対象iPhoneのSafariから、build reportに記録したad hoc導入URLを開き、OSの案内に従ってインストールします。
3. ホーム画面のSchoolFlowを開き、「合成サンプル専用」「クラウド未接続」が表示されることを確認します。
4. 本人用TestFlightを使った場合は、別のstore profileのビルドをTestFlightから入れます。ad hoc IPA用URLと混ぜません。
5. 導入後は下のPC停止・機内モード試験を実行します。

ad hocはビルド時のprofileに含まれる端末だけが導入できます。端末を追加した場合はprofile更新・再ビルドまたは正規の再署名が必要です。内部配布URLの共有範囲も本人向けに限定します。[Expoの内部配布手順](https://docs.expo.dev/build/internal-distribution/)

## 必要な本人操作

### A. Expoのアカウントとprojectを確認

1. **未完了:** Expoログイン、実際のprojectIdの関連付け、利用可能なビルド枠の確認。
2. **本人操作が必要な理由:** 現在 `whoami` は `Not logged in`。本人の認証と所有するprojectの選択が必要です。
3. **開く画面:** CLIが開くExpoのログイン画面と、[Expo dashboard](https://expo.dev/) の本人アカウント。
4. **コマンド:** [Windows準備](MOBILE_SETUP_WINDOWS.md#easとiphoneの準備) に従い、`apps/mobile` で `npx.cmd eas-cli@28.2.0 login`、`whoami`、`project:info` を実行。未関連付けなら `init`、その後 `account:usage` を確認。
5. **完了の表示:** 正しい本人アカウント、SchoolFlowの実project、利用できる枠が確認できる。仮のIDでは完了にしません。
6. **再開する作業:** 実IDを設定し、iOS端末登録・署名確認・クラウドビルドを再開します。

### B. Appleの資格と対象iPhoneを確認

1. **未完了:** Apple Developer利用資格、対象iPhoneの登録、ad hoc profileへの反映、署名。
2. **本人操作が必要な理由:** Apple側の本人認証・利用資格と、実端末で登録URLを開く操作が必要です。新たな有料契約は自動で行いません。
3. **開く画面:** [Apple Developer account](https://developer.apple.com/account/) と、`device:create` が示すURLを開いた本人iPhoneのSafari。
4. **コマンド:** `apps/mobile` で `npx.cmd eas-cli@28.2.0 device:create`、`device:list`、`credentials --platform ios`、その後 `build --platform ios --profile preview`。
5. **完了の表示:** 対象端末の登録と今回のprofileへの包含を確認し、署名された本人向けbuildが成功する。完全なUDIDをチャットや公開GitHubへ貼りません。
6. **再開する作業:** iPhone用取得・導入URLと期限を記録し、本人端末へのインストールと機内モード試験へ進みます。

### C. 各端末でインストールと機内モード試験

1. **未完了:** iPhone・Androidへの実インストール、PC停止後の起動、強制終了後の保存確認。
2. **本人操作が必要な理由:** Codexから本人の実機を操作した事実はなく、端末上での確認が必要です。
3. **開く画面:** 上記OS別の導入先、ホーム画面のSchoolFlow、機内モード設定。
4. **コマンド:** 端末では不要。PC側は開発プロセスの各端末でCtrl+Cを押し、必要なら実装ルートで `npm.cmd run db:stop` を使ってSchoolFlowのDBを停止します。
5. **完了の表示:** 以下の受入表を、機種・OS・build IDと合わせて両OSとも記録できること。
6. **再開する作業:** 結果をMOBILE_TEST_RESULTSへ反映し、不合格項目を修正・再ビルドして同じ試験を繰り返します。

パスワード・token・署名鍵は本人の認証画面または秘密保管機能へ入力します。チャット、スクリーンショット、公開Gitへ貼りません。回答・記録に必要なのは、成功/失敗、機種・OS、公開可能なbuild ID、失敗した手順です。

## 両OSの最重要受入試験

一方の端末での成功をもう一方へ転記せず、それぞれ独立して実行します。端末識別は機種名で十分です。電話番号、メール、完全なUDIDは記録しません。

| 記録項目 | Android | iPhone |
|---|---|---|
| 機種 / OS version | 未記録 | 未記録 |
| build ID / ソースcommit | 未記録 | 未記録 |
| 署名・配布方式 / 実施日 | 未記録 | 未記録 |

| 手順 | 確認する結果 | Android | iPhone |
|---|---|---|---|
| 1. 今回の配布buildを本人端末へインストール | ホーム画面にSchoolFlowアイコンがある | 未実施 | 未実施 |
| 2. PCのWeb、Worker、PostgreSQL、Metroを停止 | それらに接続できない状態で以降を行う | 未実施 | 未実施 |
| 3. アプリを終了し、端末を機内モードにする | Wi-Fiも切れていることを確認 | 未実施 | 未実施 |
| 4. ホーム画面のアイコンから起動 | API・Metro待ちにならず日本語の初期画面または保存済み一覧が開く | 未実施 | 未実施 |
| 5. PNG/JPEG/PDFサンプルを開く | 全画像・PDF3ページと根拠を表示できる。PDF2ページの500円と締切、3ページ目を確認 | 未実施 | 未実施 |
| 6. 候補を訂正・選択して確定 | 例としてタイトルへ「確認用」を追加。選択項目だけ一覧へ入り、未選択候補は入らない | 未実施 | 未実施 |
| 7. アプリを強制終了して再起動 | 同じ訂正内容が残り、同じ操作の連打で項目が増えていない | 未実施 | 未実施 |
| 8. 架空の項目を手入力して保存・再起動 | 手入力内容も残る | 未実施 | 未実施 |
| 9. 原本参照削除・項目削除を試す | 原本だけの削除では確定内容・最小根拠が残り、項目削除後は一覧から消える | 未実施 | 未実施 |
| 10. 設定からデモ初期化を実行し再起動 | この端末のデモ資料・項目が空になる。同梱サンプルから再開できる | 未実施 | 未実施 |
| 11. 文字拡大・キーボード・スクロール・戻る・復帰 | 主要ボタンを操作でき、未保存編集の破棄に案内がある。Androidの戻るも確認 | 未実施 | 未実施 |
| 12. 日付のある確定項目からICS共有 | OSの共有先選択へ渡せる。アプリが「カレンダーへ保存済み」と断定しない | 未実施 | 未実施 |

共有先アプリへの取込結果は共有先で確認します。デモから消した項目が外部カレンダーからも自動で消えるとは扱いません。

## 期限と更新

取得URLの期限と署名/profileの期限は別です。OS別の実際の期限は [MOBILE_BUILD_REPORT.md](MOBILE_BUILD_REPORT.md) に記録します。GitHub artifactの取得期限切れ、iOSのprofile期限切れ、新端末への導入には、同じソース・署名情報を確認した再ビルド等が必要です。

リモート更新は無効です。更新版は新しいbuildを本人端末へ入れます。同じ署名・アプリ識別子を維持し、保存形式の移行を検証してから更新します。実機で試していない工程を「iPhone/Android動作確認済み」と報告しません。
