# Android確認版のPages配布

GitHub Pagesには導入ページと署名済みAPKだけを置く。アプリ自体はネイティブAndroid版で、インストール後はPC・Metro・API・DBを必要としない。合成デモ専用で、実資料解析やP0本番Webを公開するものではない。

## 今回の検証記録

`validation/2026-12-11/` に修正前の再現、修正後の回帰、P0統合、APK検査、Android別JUnit・操作記録・logcat、Pagesブラウザー試験を保存する。公開前判定は `release-gate.json`、公開後のURL・全配布ファイルの照合は `40-published.json` を正とする。本人の物理Android端末での結果は未確認。

## 再現と公開順序

1. `npm run review:mobile` でローカル試験を実行し、生成ログを確認する。
2. アプリ変更をコミット/pushし、`Mobile internal preview` の署名APK生成・検査とAPI30/36の全操作試験を通す。試験側だけを訂正する場合は `Verify existing mobile APK` をbuild_runとsource_sha指定で実行する。このworkflowはAPKのビルドjob成功と、ビルド元からアプリ・依存・APK検査器に差分がないことを検査する。
3. 成功runからAPK・検査JSON・エミュレータ証跡を取得する。APK SHA-256、ソースSHA、runのheadSha、各jobの成功、JUnitの失敗ゼロを照合する。失敗runを後の成功で隠さず、再現・修正内容をレビューに残す。
4. `node scripts/build-mobile-site.mjs <APK> <android-build.json>` で `.local/pages-preview` を生成し、`node scripts/test-mobile-site.mjs` で4画面幅と実APKダウンロードを検査する。
5. 最終証跡を `.local/mobile-ui/final-api30` と `final-api36` に取得し、`node scripts/finalize-mobile-review.mjs <操作試験run ID> <APKビルドrun ID> <P0試験run ID>` で `release-gate.json` を生成する。GitHub判定・各OSの3つのJUnit・logcat・来歴・APK SHAを照合し、成功証跡をこのフォルダへコピーする。再試験時はAPKソースと試験コミットを区別する。ソース・ログ・レビュー・導入手順をコミット/pushしてから公開する。
6. `node scripts/publish-mobile-site.mjs` を実行する。未コミット変更、旧版APK、SHA不一致、native run不合格は停止する。専用Git indexで公開用6ファイルだけを `gh-pages` にコミット/pushし、Pagesの配信元を設定する。作業ブランチの切替・既定ブランチへのマージ・force pushは行わない。
7. GitHub Pages build成功後、`node scripts/verify-published-mobile-site.mjs` を実行する。HTTPS全ファイルの実バイト照合、スマホ幅表示、ブラウザーからのAPK取得を確認する。公開後記録を追加コミット/pushする。

配布対象は `index.html`、`styles.css`、`icon.png`、`SchoolFlow-preview.apk`、`release.json`、`.nojekyll` に限定する。署名秘密鍵・環境変数・端末データは含めない。更新時はversionCodeを上げ、同じ署名鍵で作る。現行ビルド番号・証明書・URLは [ビルド報告](MOBILE_BUILD_REPORT.md) を参照。

## 残る確認

Android 7/API24は依存パッケージの最小対応値であり、全機種での動作実績ではない。今回のエミュレータはAndroid 11/API30とAndroid 16/API36。本人機種の初回導入・機内モード再起動、共有先カレンダーへの取込完了は本人側で確認する。iOSのIPAは未提供。
