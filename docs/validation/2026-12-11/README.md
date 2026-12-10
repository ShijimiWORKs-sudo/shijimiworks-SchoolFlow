# Android build 2 検証証跡

実施日: 2026-12-11（日本時間）。対象は合成資料専用の確認版。保存形式のUTC時刻は日本時間より9時間前。

[コードレビュー](REVIEW.md)、[公開前の最終判定](release-gate.json)、[公開後の確認](40-published.json) を入口とする。失敗を含む初回ログも残し、修正後の成功だけで履歴を上書きしない。

| 証跡 | 内容 |
|---|---|
| 01-before-fixes.txt / 02-after-fixes.txt | 保存破損・操作上限・訂正値不一致の修正前再現と修正後 |
| 03-apk-verifier.txt | APK検査器の回帰試験6件 |
| 04-expo-doctor.txt / 05-npm-audit.json | 未解消警告。Doctor 19/20、audit moderate 3 / high 0 / critical 0 |
| checks.json / 10〜21のtxt | ローカル実行コマンド・開始終了・終了コードと全ログ。単体、型、lint、素材、両OS bundle、隔離DB/API/E2E |
| 22-windows-ci.txt | GitHub Windows CIでのP0回帰 |
| 23-android-build.json / 24-native-build-ci.txt | 完成APKの署名・素材・権限・SHAと生成ログ |
| 25-api30-first-ci.txt / 25-api30-first-results.xml / api30-share-first.png | 初回API30の失敗。OS chooserは表示済みだが、見出しShareを試験が想定していなかった |
| native-api30 / native-api36 | 再試験。3つのJUnit、API・ABI、APK来歴/再検査、logcat、CIログ、各操作commands.jsonと画面記録 |
| 30-pages-browser.json / pages-*.png | 4画面幅・相対リンク・APKダウンロードSHA256のローカル検証 |
| 31/32/35/36/37のtxt | 配布・来歴検査ツールを含むlint/型検査 |
| 33-old-apk-rejected.txt | 旧build 1の配布生成を拒否した期待どおりのエラー |
| 34-uncommitted-publication-rejected.txt | 未コミットの公開を拒否した期待どおりのエラー |
| 38/39のtxt / pdf-image-before-fix.png | 画像はみ出しの再現画面と修正後の型・単体・両OS bundle検査 |
| release-gate-before-layout-fix.json | 画像の目視不合格により取り消した旧機械判定。配布許可には使わない |
| release-gate.json | GitHubの最終成功、APK SHA、各OSの各フロー結果、APKソースと試験コードを照合した判定 |
| 40-published.json / pages-published.png | 公開後のHTTPS・全配布ファイル一致・ブラウザーでのAPK取得 |
| 41-publication.json / 42-pages-deployment.json | 公開前コミット→公開コミットの順序、Pages配信成功、HTTPS設定、公開対象6ファイル |

CIログはGitHubのsecret masking後の出力を保存し、ANSI制御文字と行末空白だけを除去している。本人の秘密鍵・token・端末情報・実資料は保存していない。エミュレータでの合格は本人の物理端末での合格を意味しない。外部カレンダーアプリでの取込完了とiOS nativeは未確認。

最終アプリと操作試験のソースは `d8558c638a95cc71ea2ce17f05d94cf55a03b292`。画像修正前のebdba59 / 359f37bの結果はSUPERSEDEDとして保存する。後続の文書・配布ツールのコミットでAPKを差し替えていない。公開前ログのコミットはgh-pagesのコミット本文に記録する。公開後記録は別コミットで追記する。
