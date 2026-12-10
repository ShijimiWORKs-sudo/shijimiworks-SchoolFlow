# Windowsセットアップ・起動・停止

確認環境はWindows上のPowerShell、Node.js 24.21.0、npm 11.19.0、Python 3.12.0、native PostgreSQL 17.12、Playwright Chromiumです。日本語パス `C:\制作データ\25_SchoolFlow\schoolflow` で実行しました。iPhone／Android実機での確認ではありません。

## 1. 必要なソフトを確認

```powershell
node --version
npm.cmd --version
python --version
git --version
```

Node.js 24以降とPython 3.12以降を推奨します。ローカルPostgreSQLバイナリはnpmの開発依存に固定しています。既存のDBサーバーやDockerはローカル合成経路には不要です。live用隔離decoderには別途Dockerを実行できるホストが必要です。

リポジトリを別PCへ取得する場合は、空の作業フォルダで次を実行します。

```powershell
git clone --branch work/schoolflow-p0 https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow.git schoolflow
```

## 2. 依存関係をインストール

```powershell
Set-Location -LiteralPath 'C:\制作データ\25_SchoolFlow\schoolflow'
npm.cmd ci
python -m venv .venv
& '.\.venv\Scripts\python.exe' -m pip install -r requirements-dev.txt
npx.cmd playwright install chromium
```

npmに統一しています。版はpackage.jsonとpackage-lock.jsonに固定しています。Python環境のactivateは不要です。企業ネットワークで配布元への接続が禁止されている場合は、npm／PyPI／Playwright配布元の接続を確認してください。

## 3. 環境変数を設定

```powershell
npm.cmd run setup:local
```

初回だけ `.env` を作り、異なるDBロールのパスワード、cookie暗号鍵、Worker内部tokenを乱数生成します。既存 `.env` は上書きしません。ファイルを公開しないでください。localは付属合成資料専用です。

`.env.example` は用途と設定元を記載した雛形です。liveの設定値を推測で埋めたり、localから黙って切り替えたりしません。実接続は [OPERATIONS.md](OPERATIONS.md) の手順で準備します。

## 4. DBを起動・初期化

PowerShell Aで実行し、開いたままにします。

```powershell
Set-Location -LiteralPath 'C:\制作データ\25_SchoolFlow\schoolflow'
npm.cmd run db:start
```

`PostgreSQL ready at 127.0.0.1:55432` と表示されれば起動成功です。データは `.local/postgres` に保存します。Windows native PostgreSQLの日本語パス問題を避けるため、`%LOCALAPPDATA%/SchoolFlow/<作業先ハッシュ>/project` に作業フォルダを指すjunctionを作成します。元資料や別DBは移動・削除しません。

PowerShell Bで実行します。

```powershell
Set-Location -LiteralPath 'C:\制作データ\25_SchoolFlow\schoolflow'
npm.cmd run db:migrate
```

全migration、ローカルAuth shim、2名の合成参加許可、有限の予算設定を適用し、`Migrations complete` を確認します。再実行は適用済みmigrationと設定を保持します。家庭の再作成やseed再実行で検証枠は再付与されません。

## 5. WebとWorkerを起動

PowerShell Bで続けます。

```powershell
npm.cmd run dev
```

Webは `http://127.0.0.1:3000`、Workerは `http://127.0.0.1:3101/health` です。必ず127.0.0.1のURLを開いてください。`localhost`へ変える場合はSF_APP_ORIGINも一致させて再起動します。接続元不一致はCSRF検査で拒否します。

画面で次を確認してください。

1. SchoolFlowと「ローカル検証モード」の表示。
2. 利用説明に同意し、「検証アカウントAで入る」。初回は家庭名を登録。
3. 設定でAI処理への同意。任意分析は拒否したままでも使えます。
4. 資料取込画面から合成PNG/JPEG/PDFを取得して選択。PDFは対象ページと回転を指定。
5. 処理状況→根拠付き候補。編集・対象・確認事項を選び、共有範囲に同意して確定。
6. 確定一覧からICSを受け取る。カレンダーへ保存されたかは保存先で確認。
7. 原本のみ削除すると確定項目・最小根拠は残ることを確認。

未設定liveサービスへ自動接続しません。手入力はAI利用枠がなくても使えます。アカウント削除前には所有する家庭を削除し、10分以内の認証証明を要求します。

## 6. 停止と再開

PowerShell BでCtrl+Cを押し、WebとWorkerを停止します。PowerShell AでCtrl+Cを押すとDBをfast shutdownします。再開はdb:start→devの順です。データ・.envは残ります。

起動端末を閉じたあともDBだけ残った場合は、実装ルートで `npm.cmd run db:stop` を実行すると、指定したSchoolFlow DBをpg_ctlで停止できます。起動にもpg_ctlを使用し、Windows管理者権限の端末/CIでは制限tokenへ切り替えて実行します。

起動元の端末が異常終了してプロセスが残った場合は、次で対象PIDを確認します。

```powershell
Get-NetTCPConnection -State Listen -LocalPort 3000,3101,55432 -ErrorAction SilentlyContinue |
  Select-Object LocalAddress,LocalPort,OwningProcess
```

PIDのコマンドラインと作業先がSchoolFlowのものかを確認してから、そのPIDだけを停止してください。プロセス名を指定した一括終了はしないでください。DBデータフォルダを稼働中に削除しないでください。

## 7. 試験とbuild

すべて実装ルートで実行します。test:db/test:api/test:e2eにはローカルPostgreSQLを起動しておきます。API/E2E用のWeb・Workerは試験runnerが別ポートで起動します。通常の3000/3101を停止する必要はありません。自動生成する試験データは合成資料のみです。

```powershell
npm.cmd run contracts
npm.cmd run lint
npm.cmd run typecheck
npm.cmd test
npm.cmd run test:db
npm.cmd run test:api
npm.cmd run test:e2e
npm.cmd run build
```

test:dbは専用名の使い捨てDBを作り、migrationを最初から適用して実ロールで試験し、そのDBだけを終了時に削除します。test:api/test:e2eも実行ごとに専用DB・Storage・空きポートを用意し、production buildと起動を経て実行し、所有するプロセスと試験用データだけを片付けます。通常環境のA/B家庭や利用枠は変更しません。20回/日の上限等を緩めずに繰り返し試験できます。実サービスモードでは実行しないでください。

APIとE2Eをまとめて試す場合は `npm.cmd run test:integration` を使うと、1回のbuildと専用環境で両方を実行できます。

build成功後の起動確認はdevを止め、別端末でWorkerを起動して実行します。

```powershell
npm.cmd run dev:worker
# 別のPowerShellで
npm.cmd start
```

テストの画面・失敗情報は `.local/`、`test-results/`、`playwright-report/` を確認します。Gitには含めません。

## 8. 問題の確認

| 表示・症状 | 確認先 |
|---|---|
| DBへ接続できない | PowerShell A、55432の競合、.envのDB接続先 |
| CONFIG_VERSION／CONFIG_REQUIRED | db:migrate、runtime_settingsとSF_PROVIDER_CONFIG_VERSIONの一致 |
| CSRF_FAILED | ブラウザーURLとSF_APP_ORIGIN。再読込でtokenを更新 |
| LOCAL_FIXTURE_ONLY | tests/fixturesの未改変ファイルか。任意ファイルは拒否する仕様 |
| 解析が待機のまま | Workerの/health、3101、内部token、outbox。1分回収も確認 |
| 削除が未完了 | Worker、private Storage権限、journal書込先、Auth管理削除 |
| 再参加できない | 14日検証枠とadmission claim。家庭作り直しで戻らない仕様 |

一般ログには相関IDと分類のみを残します。本文・OTP・token・DB URLを問い合わせやGitHubへ貼り付けないでください。
