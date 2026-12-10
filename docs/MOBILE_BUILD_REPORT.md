# モバイル確認版ビルド報告

更新日: 2026-12-10（日本時間）。この初回文書はソース確定前の状態です。クラウドビルドはソースコミットを記録した後に起動し、結果文書は別コミットで追記します。

## Android

| 項目 | 状態 |
|---|---|
| ビルド元ソース | 次のソースコミット後に確定 |
| profile | GitHub Actions `Mobile internal preview` のrelease APK経路。EAS `preview` 相当のdemo/internal、developmentClient false |
| build ID | 未発行 |
| package / version | `jp.shijimiworks.schoolflow.preview` / 0.1.0 (1) |
| 署名 | 専用内部確認用証明書。秘密鍵はGitHub SecretsとGit除外のローカルbackup。公開証明書SHA256 `bea92b17b199504f27f25a1f7772bafbad33acbae24ecb1aa546b0f6a34a869c` |
| 成果物 / 取得URL | 署名済みAPKのビルド・検査後に追記。現時点で発行なし |
| 導入 | [導入手順](MOBILE_INSTALL.md)。APKを本人Androidで開き、対象ブラウザのインストール許可を与える |
| 期限 | Actions artifactは生成後30日。APK自体はartifact期限では停止しない。証明書有効期限2056-12-10、継続更新には同じ署名鍵を使う |
| 実機 | 本人Androidへのインストール・起動・機内モード再起動は未確認 |

Windowsからの代替クラウド経路は `apps/mobile` で `npx eas-cli@28.2.0 build --platform android --profile preview`。正しいExpoプロジェクト登録と同一のAndroid署名鍵の取込が必要です。

## iPhone

| 項目 | 状態 |
|---|---|
| ビルド元ソース | 次のソースコミット後に確定。iOS JS/asset出力とnative署名は別工程 |
| profile | EAS `preview`: internal、developmentClient false、simulator false、demo |
| build ID / IPA | 未発行 |
| bundleIdentifier / version | `jp.shijimiworks.schoolflow.preview` / 0.1.0 (1) |
| 署名・配布 | 本人登録iPhone向けad hocを予定。Apple資格、UDIDを含む実provisioning、署名証明書は未確認 |
| 取得URL / 導入URL | 未発行。インストール可能とは判定していない |
| 期限 | 実profile・証明書発行後に確定。期限前にprofileを更新し再ビルド/再署名 |
| 実機 | 本人iPhoneへのインストール・機内モード起動・保存再読込は未実施 |

Expo CLIは未ログインで、実projectIdや利用枠を確認できていません。仮IDを設定していません。本人操作の「未完了・理由・画面・コマンド・成功表示・再開工程」は [MOBILE_INSTALL.md](MOBILE_INSTALL.md) と [MOBILE_SETUP_WINDOWS.md](MOBILE_SETUP_WINDOWS.md) に記載しました。パスワード、token、秘密鍵、完全なUDIDをチャットやGitへ掲載しないでください。

既存の本人用TestFlight資格がある場合だけ `testflight`（store、developmentClient false）を使います。ad hoc IPAはTestFlightへ送信しません。新規有料契約・ストア一般公開は行っていません。
