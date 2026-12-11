# 実資料の端末内保存とプライバシー

確認日: 2026-12-11（日本時間）。この文書は開発者向け追加設計であり、実機試験の完了証明ではない。

## データの境界

原本、読み取った全文、抽出結果、訂正履歴、確定項目、設定を端末内 vault に保存する。Supabase、Firebase、外部 OCR／AI、独自サーバー、GitHub、分析サービスへ送る実装は置かない。カレンダーに渡す本人承認済みの最小情報はこの境界とは別であり、外部サービスへ同期され得ることを登録前に説明する。

ネイティブエラーは固定コードと固定の日本語案内に変換し、例外 cause、ファイル名・URI、原文・認識文字列を logger／JavaScript error へ添付しない。ML Kit の内部診断については公式規約と実 APK のログ／通信試験を併記する。機内モード成功だけではオンライン時の漏えい不存在を証明しない。[ML Kit Terms & Privacy](https://developers.google.com/ml-kit/terms)

## Android

保存先は `Context.noBackupFilesDir/schoolflow-parent-v1`。共有ストレージ、MediaStore、写真ギャラリーを使わない。写真アプリによる自動アップロード対象へ書き出さない。

AES-256-GCM で原本・OCR・StringStore を暗号化し、認証タグを検証する。各保存に新しい Android Keystore 鍵とランダム nonce を作る。AAD で保存 key のハッシュと形式を認証し、暗号文の置き換えを検出する。ファイル名は保存 key の SHA-256、原本のファイル名や学校名を使用しない。AtomicFile の commit 完了後に旧鍵を削除し、起動時に未参照鍵を回収する。

取り込み直後の crash を回収できるよう、原本保存より先に UUID だけの marker を作る。正常に読み込めたアプリ状態の retainedIds と照合して orphan を削除する。読込エラー時には勝手に初期化／prune しない。

Keystore 鍵はアプリが raw key として取得しない。hardware-backed／StrongBox 利用の有無は端末に依存し、全端末でハードウェア格納されるとは主張しない。[Android Keystore](https://developer.android.com/privacy-and-security/keystore)

`allowBackup=false` に加え `schoolflow_backup_rules.xml` と `schoolflow_data_extraction_rules.xml` の cloud-backup／device-transfer を全ドメイン除外する。noBackupFilesDir は Android のバックアップ対象外であり、メーカーによって allowBackup=false だけでは D2D が止まらない点を補う。OS が新たな転送方式を追加しても no-backup 配下を使用する。実機の backup／restore／端末移行は別に検証が必要。[Auto Backup](https://developer.android.com/identity/data/autobackup)

## iOS

`Library/Application Support/SchoolFlowParent-v1` を使い、ディレクトリと保存する各ファイルに `isExcludedFromBackup=true` と Complete File Protection を設定する。原本・OCR・状態を CryptoKit AES-GCM で暗号化する。保存ごとに生成した鍵は Keychain の専用 service、`kSecAttrSynchronizable=false`、`kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly` に格納する。パスコード未設定や鍵を利用できない場合は保存を停止する。パスコードを解除するとこの class の鍵が失われ、資料を開けなくなる可能性を案内する。[Keychain accessibility](https://developer.apple.com/documentation/security/restricting-keychain-item-accessibility)、[WhenPasscodeSetThisDeviceOnly](https://developer.apple.com/documentation/security/ksecattraccessiblewhenpasscodesetthisdeviceonly)

Apple は backup 除外値を system への指針であり絶対の不包含保証ではないと説明している。このため設定だけで「クラウド backup／移行への流出なしを検証済み」としない。鍵の同期禁止・移行しない class、暗号化、backup 除外、実機 restore 試験を合わせて確認する。[Optimizing Your App’s Data for iCloud Backup](https://developer.apple.com/documentation/foundation/optimizing-your-app-s-data-for-icloud-backup)

iOS file picker は今回 fail-closed、撮影と合成試料だけを扱う。写真ライブラリへの保存 API は呼ばない。Swift 実装は [署名なし arm64 Simulator Release compile](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48716333372) を通過した。実機・Keychain の動作・撮影は未検証であり、Android の結果を流用しない。

## 一時データ、表示、削除

カメラ撮影と Android PDF の seekable input／render output は、処理中だけ app-private noBackup staging を使用する。表示用 PNG は同じ root の previews に置く。これらは処理中には平文の一時ファイルであり、「ディスク上に平文が一切ない」とは説明しない。原本は取込完了後 AES-GCM vault へ移し、staging を finally で削除する。起動時・cleanup・reset、background の preview 回収を実装する。強制終了直後の残存物は次回起動の cleanup 対象。ファイル削除失敗・OS kill・容量不足の検証を必須とする。

Android は実資料表示中に FLAG_SECURE を有効にして screenshot／recents の露出を抑える。合成のみの確認画面では証跡撮影のため解除できる。原本を消しても実資料由来の OCR／項目／履歴が残る間は sensitive を維持する。iOS は background の画面を覆うが、foreground screenshot 自体を一般 API で禁止できるとは主張しない。

個別削除は原本・OCR に対応する鍵を先に削除してから暗号文を削除する。初期化は専用 service の全鍵を先に失効する。上書き保存時も鍵を更新し、古い暗号文に現在の鍵を再利用しない。フラッシュ媒体の wear leveling により物理ブロックの消去までは保証できないため、鍵破棄を含む暗号学的削除と通常ファイル削除を区別する。外部カレンダー、本人が外部で作ったコピー、元の選択ファイルは勝手に消さない。

## テスターへの実資料利用を許可する前の確認

- release APK の INTERNET／ACCESS_NETWORK_STATE 不在、Camera／Calendar 以外の不要な読取・録音・ストレージ権限不在。
- 初回・機内モード・オンラインの実日本語読み取り。オンライン時はアプリ UID／process のネットワーク観測と provider の挙動を確認。
- システム local provider は取得可能、クラウド provider／virtual／partial document／pipe URI は拒否。
- PDF 隔離 process、timeout、破損・暗号化・巨大寸法・多ページ、画像25MP超、回転・crop・傾き。
- 保存失敗／kill／再起動／破損値／鍵消失時の非破壊案内、 orphan 回収、一時画像の残存・表示キャッシュ。
- backup／restore／D2D／アンインストール／初期化と、古い暗号文を現行鍵で開けないこと。
- logcat・JavaScript error・解析 SDK に原文やファイル名が記録されないこと。

commit `3a7dca82e7ce9a5b8d97a7d31d6444581bf0b058` の [Android 成果物検査](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48716333346) では禁止通信権限の不在、backup の両経路、非公開 camera／隔離 PDF service、日本語モデル同梱と署名を確認した。これは構造検査であり、端末の backup／移行、ネットワーク実測、削除後の残留確認を代替しない。この一覧の未実施項目は `PARENT_BETA_TEST_RESULTS.md` に残す。合成資料による試験が終わる前に、一般保護者へ実資料テストの安全確認済みとは伝えない。

## 最終Android開発者検証

最終APK source `c9442e3`、native run `48733990365` のAPI30/36で、各16フロー、継続app UIDログ監査、online app UIDのIPv4/IPv6 OUTPUT 0、一時画像回収、暗号化object検査、原本/文章削除、破損時非破壊停止、明示初期化・再起動が成功した。構造検査では完成APKのbackup/cloud/D2D除外を確認。公開ゲートは `test-logs/parent-beta/release-gate.json`。

これに基づき、個人情報を隠し、先に合成試料で動作確認する保護者向け限定テストを許可する。物理端末のbackup/restore/移行、各社Android、iPhone、OSやGoogleサービス等の別UID通信、Google/LINEの実アカウント同期は未確認であり、この開発者ゲートに含めない。端末内の平文一時処理、暗号学的削除と物理消去の違いについては前述の制限を維持する。
