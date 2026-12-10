# Android公開前レビュー

対象: `apps/mobile`、共通日付/ICS、端末adapter、署名APK検査、CI、静的導入ページ。実資料・通常家庭のDBは対象外。

## 発見と対応

| ID | 重要度 | 問題 | 対応・再現 |
|---|---|---|---|
| R1 | 高 | 保存済み候補のtitle/inference_flags、receiptのitemIds/重複IDを破損検査が通し、描画や操作で例外になり得た | 型・構造・操作ID一意性をロード時に検査。破損原文を消さず案内する。01-before-fixes / 02-after-fixes |
| R2 | 中 | 操作履歴1000件で新規作成だけでなく削除も停止した | 履歴の削除防止記録を捨てず、上限時も破壊操作だけ許可。削除後の古い作成再送を拒否する回帰試験 |
| R3 | 中 | 候補訂正を直接確定すると、候補画面に原文タイトルが残り確定一覧と不一致 | 確定値をeditedへ保存、original/evidenceを維持。回帰試験 |
| R4 | 高（検証） | 複数shellコマンドの先行試験が失敗しても、最後の成功でCIが緑になる可能性 | native試験をset -euo pipefailの単一shellへ集約。通常/拡大/追加試験のどれかが失敗すればjob失敗 |
| R5 | 中（権限） | Expo template由来SYSTEM_ALERT_WINDOWがreleaseに残っていた | 明示除外し完成APK検査の禁止一覧にも追加 |
| R6 | 中（配布） | Actions artifactは期限付き・GitHubログイン必須で本人のAndroid導入を妨げる | 検証後のAPKとSHA256を静的GitHub Pagesで配布。公開前ローカル試験と公開後HTTP/hash検証を実施 |

## 検証範囲と限界

既存の競合・冪等性・書込失敗・移行・破損・不正日付・ICSを維持し、原文/訂正の分離と上限時の削除を追加。P0回帰は使い捨てDBと別ポートを使用する。

ネイティブ試験は署名release APK、API別エミュレータ、機内モード、通常/130%文字サイズ、PNGの訂正確定・force-stop後保持・OS共有・削除/reset、追加のJPEG/PDF原文と手入力保存を対象にする。本人の物理Android端末、実カレンダーへの取込完了、iOS署名・実機は未確認として残す。

既知のExpo Doctor React重複1件はWeb19.3.1とnative19.3.0の意図的な分離。bundle検査で各nativeに1copyしか含まれないことを確認する。依存監査の未解決項目は05-npm-audit.jsonを参照。任意資料・実OCR/AI・本番クラウド・P1全体の公開ではない。

公開順序: ローカル/ネイティブ試験とコードレビュー → このフォルダへログ保存 → 実装・結果コミット/push → 検証済み静的サイトをgh-pagesへcommit/push → Pages有効化 → 公開URLとAPKを再検証。
