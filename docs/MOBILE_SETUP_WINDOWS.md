# モバイル確認版のWindows準備

作業ルートは `C:\制作データ\25_SchoolFlow\schoolflow`、モバイルのアプリルートはその下の `apps/mobile` です。Gitの管理ルートは移動しません。本人への導入は [MOBILE_INSTALL.md](MOBILE_INSTALL.md)、ビルド結果は [MOBILE_BUILD_REPORT.md](MOBILE_BUILD_REPORT.md) を参照してください。

## 依存関係と確認

採用環境はNode 24.21.0/npm 11.19.0、Expo 58.1.2、React Native 0.88.2です。モバイルReactは19.3.0、既存Webは19.3.1。依存関係は `package-lock.json` に固定しています。

```powershell
Set-Location -LiteralPath 'C:\制作データ\25_SchoolFlow\schoolflow'
git status --short
git branch --show-current
node --version
npm.cmd --version
npm.cmd ci
```

対象ブランチは `work/schoolflow-mobile-preview`。既存の未コミット変更を破棄して切り替えないでください。この確認版の準備・実行には `.env` の作成、P0のWeb/Worker/PostgreSQLの起動・migrationは不要です。

次の環境値は秘密を含みません。ExpoにP0用の `.env` を自動読込させません。

```powershell
$env:EXPO_NO_DOTENV = '1'
$env:SCHOOLFLOW_MODE = 'demo'
npm.cmd --workspace @schoolflow/mobile run typecheck
npm.cmd --workspace @schoolflow/mobile run lint
npm.cmd --workspace @schoolflow/mobile run doctor
npx.cmd tsx --test tests/mobile/*.test.ts
npx.cmd tsx scripts/generate-mobile-assets.ts --check
npx.cmd tsx scripts/check-mobile-boundary.ts
```

`--check` は既存fixtureを変更せず、原本のSHA-256、全PDFページの再描画、候補と根拠、生成済みassetsの一致を検査します。生成物を更新する必要がある場合だけ `npx.cmd tsx scripts/generate-mobile-assets.ts` を実行します。`tests/fixtures/generate.ts` を再実行して既存原本を置き換える必要はありません。

Expo Doctorは採用時19/20項目でした。WebとモバイルのReactが異なるための重複報告を記録しています。Metroの `react` / `react/*` 固定と両OS出力のsource map確認を合わせて扱い、doctor単独を全項目PASSとは記録しません。Reactを一括で上書きしたり、追加の警告を黙って無視したりしないでください。

## 両OSのJSとassetsを出力

```powershell
npm.cmd --workspace @schoolflow/mobile run export:android
npm.cmd --workspace @schoolflow/mobile run export:ios
```

出力先は `.local/mobile-export/android` と `.local/mobile-export/ios`。これはJS/asset出力であり、APK/IPAの生成や実機起動の成功ではありません。最終試験結果とsource map確認は [MOBILE_TEST_RESULTS.md](MOBILE_TEST_RESULTS.md) に記録します。

画面開発でMetroを使う場合は `npm.cmd --workspace @schoolflow/mobile run start` を実行できます。Expo Goや開発サーバー上の表示は、今回のPCなし単独起動の合格には含めません。完了条件の試験には署名済みの配布ビルドを使用します。

## ソース送信前

`.easignore` は `.env`、秘密・署名ファイル、作業DB・Storage、`.local`、node_modules、試験成果物、実装に不要なサーバー・設計資料を除外します。npm workspaceの解決に必要なpackage manifestは残します。境界検査は除外ルールだけでなく、残るファイルと必要なソース/assetも確認します。

```powershell
git rev-parse HEAD
git status --short
npx.cmd tsx scripts/check-mobile-boundary.ts
```

レビュー済みソースをコミットし、そのSHAを記録してからビルドします。build reportを後から追記した場合は、ビルド元コミットと報告コミットを別々に記録します。ローカルの静的検査は、実際のアップロードarchiveや完成したAPK/IPAの検証を代替しません。

## Androidの署名release APK

現在は既存のGitHub Actionsを使う作成経路を整備しています。実行ID・成功/失敗・取得URLは [MOBILE_BUILD_REPORT.md](MOBILE_BUILD_REPORT.md) のAndroid欄が正です。workflowの追加やJS出力だけをAPK成功とは扱いません。[リポジトリのActions](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions) で対象コミットの実行を確認します。

内部確認用のPKCS12署名鍵は `.local/mobile-signing` に保管し、CIへはGitHub Actions secretsから渡します。鍵・パスワード・そのbase64表現をログや文書へ出力しません。作成済みの署名鍵を不用意に再生成しないでください。将来EASへAndroidビルドを移管する場合も同じ署名鍵を使用し、既存インストールとの更新互換性を保ちます。

EAS経路を使う場合も `preview` は `developmentClient:false`、`distribution:internal`、`android.buildType:apk`。AABだけでは端末へ直接導入できません。[ExpoのAPK手順](https://docs.expo.dev/build-reference/apk/)

## EASとiPhoneの準備

EAS CLIはプロジェクト依存から外し、固定版 `npx.cmd eas-cli@28.2.0` を使用します。EASコマンドは必ず `apps/mobile` から実行します。[Expoのmonorepo手順](https://docs.expo.dev/build-reference/build-with-monorepos/)

```powershell
Set-Location -LiteralPath 'C:\制作データ\25_SchoolFlow\schoolflow\apps\mobile'
$env:EXPO_NO_DOTENV = '1'
$env:SCHOOLFLOW_MODE = 'demo'
npx.cmd eas-cli@28.2.0 whoami
```

調査時は `Not logged in` で、実際のprojectIdは未設定です。Apple Developerの利用資格、対象端末、署名・profileも未確認です。存在しないprojectIdを仮のUUIDで補わず、本人が実アカウントへログインして確認します。

```powershell
npx.cmd eas-cli@28.2.0 login
npx.cmd eas-cli@28.2.0 whoami
npx.cmd eas-cli@28.2.0 project:info
```

ログインはCLIが開く本人のブラウザー画面で完了します。未接続なら、本人の既存SchoolFlow projectを確認して `npx.cmd eas-cli@28.2.0 init` の対話で関連付けます。既存projectがない場合は、この内部確認版のprojectを本人アカウント内へ作成します。現在の動的app.configがprojectIdの自動追記に対応しない場合は、Expo画面に表示された実IDをこのPowerShellセッションへ設定します。

```powershell
$env:SCHOOLFLOW_EAS_PROJECT_ID = Read-Host 'Expoに実在するSchoolFlow projectId'
npx.cmd eas-cli@28.2.0 project:info
npx.cmd eas-cli@28.2.0 account:usage
```

所有者・project・利用可能なビルド枠を確認します。有料契約・プラン変更は自動で行いません。本人のパスワード、token、秘密鍵、完全な端末識別子をチャットやGitHubへ貼る必要はありません。CLIのログイン方法とコマンドは [EAS CLI 28.2.0](https://docs.expo.dev/eas/cli/) を参照してください。

対象iPhoneを登録し、実際のad hoc profileへ反映してから、対話形式でビルドします。

```powershell
npx.cmd eas-cli@28.2.0 device:create
npx.cmd eas-cli@28.2.0 device:list
npx.cmd eas-cli@28.2.0 credentials --platform ios
npx.cmd eas-cli@28.2.0 build --platform ios --profile preview
```

`device:create` が示す登録URLを本人のiPhoneで開きます。端末登録だけでは古いprofileの更新完了とはみなしません。profileに対象端末が含まれることを確認し、更新・再ビルドが必要なら対話で行います。非対話ビルドは既存profileを再利用する場合があるため、初回準備を `--non-interactive` だけで済ませません。[Expoの内部配布](https://docs.expo.dev/build/internal-distribution/)

本人用TestFlightが既に利用できる場合は、`testflight` profileのstoreビルドを別途使用できます。ad hoc IPAをTestFlightへ提出しません。本人向けTestFlightの処理・導入が完了するまでは、インストール可能とは報告しません。一般公開や外部テスター募集には広げません。

リモート更新は無効です。コードや同梱資料を変更したら新しいコミットから配布ビルドを作り、AndroidのversionCode/iOSのbuildNumber・署名期限を確認して更新します。WindowsにMacがなくてもEASのクラウドビルド経路を利用できますが、Expo/Appleの本人認証・資格・端末登録は別途必要です。
