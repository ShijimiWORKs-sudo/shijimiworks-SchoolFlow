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
| R7 | 中（試験互換） | API30のOS共有見出しはShareで、API36向けの見出し判定が失敗 | 25-api30-first-ci/resultsとapi30-share-first.pngで実際のchooser表示を確認。PNG/ICSともShareの完全一致を追加し、全フローを再実行。アプリ例外はlogcatにない |
| R8 | 高（表示） | 操作試験成功後の目視でPDF原文画像の横はみ出しを発見。React Native Imageが同梱画像の固有heightを既定値に足し、widthとaspectRatioだけでは解消しない | pdf-image-before-fix.pngに記録。heightをundefinedで明示解除し、画像自体のtestIDへスクロールする試験へ変更。再ビルド後に両APIの全操作がPASS、JPEG/PDFの文字と画像が左右のカード幅に収まることを目視確認 |

## 検証範囲と限界

既存の競合・冪等性・書込失敗・移行・破損・不正日付・ICSを維持し、原文/訂正の分離と上限時の削除を追加。P0回帰は使い捨てDBと別ポートを使用する。

R8以前の機械判定は `release-gate-before-layout-fix.json` にSUPERSEDEDとして保存し、配布許可には使用しない。追加試験は見出しだけでなく画像自体を対象にする。[MaestroのscrollUntilVisible仕様](https://docs.maestro.dev/reference/commands-available/scrolluntilvisible)の既定の可視率は100%だが、nativeのアクセシビリティ境界に依存するため、画像全体が一枚のスクリーンショットに収まる保証とは扱わない。上下はスクロールして閲覧し、左右のはみ出し解消をスクリーンショットでも確認する。

ネイティブ試験は署名release APK、API別エミュレータ、機内モード、通常/130%文字サイズ、PNGの訂正確定・force-stop後保持・OS共有・削除/reset、追加のJPEG/PDF原文と手入力保存を対象にする。本人の物理Android端末、実カレンダーへの取込完了、iOS署名・実機は未確認として残す。

既知のExpo Doctor React重複1件はWeb19.3.1とnative19.3.0の意図的な分離。bundle検査で各nativeに1copyしか含まれないことを確認する。依存監査の未解決項目は05-npm-audit.jsonを参照。任意資料・実OCR/AI・本番クラウド・P1全体の公開ではない。

公開順序: ローカル/ネイティブ試験とコードレビュー → このフォルダへログ保存 → 実装・結果コミット/push → 検証済み静的サイトをgh-pagesへcommit/push → Pages有効化 → 公開URLとAPKを再検証。

## 配布経路の検証

30-pages-browser.json: 320/390/768/1280pxの横はみ出し、本文・対象OS案内、相対URL、コンソール/通信エラー、ボタンから取得したAPKのSHA256を検査しPASS。390/1280pxのスクリーンショットを目視し、本文・導入ボタン・手順の欠けがないことも確認。33-old-apk-rejected.txtはbuild 1の拒否、34-uncommitted-publication-rejected.txtは未コミット時の公開拒否という期待どおりの負例。

旧APKに固定されていた一時workflow mobile-verify.ymlは、build_run/source_shaを必須入力にする再検証用へ修正。APK生成jobの成功、ビルド元と試験コミット間のアプリ・依存・検査器の差分なしを確認した上で、同じAPKをAPI30/36で再試験する。公開スクリプトは配布対象6ファイル以外を拒否し、試験コミットのGitHub run成功とアプリ差分なしも再照合する。

依存監査はhigh/critical 0、moderate 3（Expo→fingerprint→minimatchの推移依存）。自動修正提案はExpo 52へのメジャーダウングレードのため適用していない。既知の未解消項目として残し、本番化前の依存更新対象とする。Expo Doctorの重複警告も全件成功とは記載しない。

## 公開前の最終結果

ソースd8558c6、APK SHA256 `1944ad1893844206009bdb00f50be9bb251a4709267219a9665b41281ec1c1a7`。run 48587051469のビルド・API30/36がすべて成功し、各OSで通常/130%/追加フローの計6フローPASS。各フローのReactNativeJS/AndroidRuntimeログにもエラー・クラッシュなし。画面記録でJPEG/PDFの左右の収まりと原文文字を確認。P0はrun 48587051485で全工程成功。

単体・DB・API・ブラウザー・APK検査器の計94ケース（30+27+20+8+3+6）、型・lint・契約・素材・bundle・4画面幅の配布ページを検証した。公開前の根拠はrelease-gate.jsonと各ログ。本人実機、外部カレンダー保存完了、iOS nativeは引き続き未確認。これらの結果をコミット/pushしてからPagesを有効化する。

## 公開後確認

公開前ログと配布ツールを `e8fbce4931db5126cac6c498bcfc70782433f76e` でコミット/pushした後、公開用6ファイルを `f43dd353ac52b015fca423fcbd357ee4df213192` でgh-pagesへpushし、Pagesを有効化した。既定ブランチへのマージは行っていない。

2026-12-11 01:21 JST、公開HTTPSでHTML/CSS/icon/配布情報/APKのすべてがHTTP200、ローカル配布物との全バイトSHA一致。390pxブラウザーで表示・ダウンロード成功、エラーなし。詳細は40-published.json、公開コミットの順序は41-publication.json、配信成功とHTTPS設定は42-pages-deployment.jsonに保存。公開後の証跡は後続コミットで追加する。
