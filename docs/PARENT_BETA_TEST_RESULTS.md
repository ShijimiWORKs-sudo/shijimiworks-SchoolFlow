# 保護者向けテスト版の開発者試験

確認日：2026-12-11（日本時間）。対象は `work/schoolflow-parent-beta`。実際の学校プリント、児童名、本人Googleアカウントを試験データに使用していない。

## 判定の扱い

最終判定：開発者の合成資料試験と公開前ゲートはPASS。Androidの管理された保護者向けテストへ配布可能。本人/テスターの実機、Google家族共有、LINE、iPhone実行の未確認事項は後述のとおり残る。

| 最終確認 | 結果 |
|---|---|
| 固定した配布APK | source c9442e3、SHA256 937aec51e4e7aaf881f8b8117ca4cdd2ad16705bb34de73ec52d50b830626f0b |
| Android 11 / API30 | 全16フロー成功、継続ログ875.1秒・4375行、本文sentinel0 |
| Android 16 / API36 | 全16フロー成功、継続ログ913.7秒・5301行、本文sentinel0 |
| online通信 | 両APIのapp UID OUTPUTはIPv4/IPv6とも0 packets/0 bytes。別UIDのOS同期等は観測対象外 |
| 保存・削除 | 暗号化object、前景previewと背景回収、原本/文章3 object削除、破損時の非破壊停止、明示初期化後0 object/0 markerを確認 |
| カレンダー | LOCAL providerの登録1件・更新1件・明示削除0件を独立照合。Google/家族/LINE同期の試験ではない |
| 最終run / test commit | [48733990365](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48733990365) / 887e214f5429226407ba3728cbea63b85b7c7a03 |
| 公開前ゲート | source/run/API/ABI/APK digest・全testcaseを照合してPASS。人工故障系8試験で17不合格ケースを拒否 |
| 説明書・配布画面 | PDF7頁を全頁視認、実画面4枚、4リンク。配布4画面の390px表示と12ファイル/実APKダウンロードのローカル照合PASS |

最終証跡は `test-logs/parent-beta/release-gate.json` と `native-final-api30/`・`native-final-api36/`。以下の不合格・部分合格runは修正経緯として残し、最終合格へ置き換えたり未到達工程を成功扱いにしたりしていない。

## ローカルで確認済み

| 試験 | 結果 | 証拠 |
|---|---|---|
| 既存P0単体 | 30件成功 | test-logs/parent-beta/p0-unit.txt |
| 既存P0結合・E2E | 使い捨てDB/API/独立WorkerとWindows Chromiumの3シナリオ成功 | test-logs/parent-beta/p0-integration.txt |
| 既存Webの本番ビルド | 成功 | test-logs/parent-beta/web-build.txt |
| モバイル型検査 | 成功 | test-logs/parent-beta/typecheck.txt |
| 旧モバイル＋parent純粋ロジック | 90件成功（Windows）。Linux CIでは89件成功・Windows専用画像再生成1件skip | test-logs/parent-beta/unit.txt |
| Android/iOS JS出力 | Hermes生成・現在ソース照合成功。native実行ではない | test-logs/parent-beta/metro-export.txt |
| native境界・APK検証器の故障系 | 19件成功。Android/iOSのソース検査。実APK/実行とは別判定 | tests/parent-native |

## レビューで修正した不具合

- アプリminSdk 24に対し追加moduleが26を要求しmanifest結合が失敗した。利用APIを確認してmoduleを24へ合わせた。権限やmanifest制約の無視で回避していない。
- 候補編集の改訂番号へ文書の改訂番号を渡していたため、他項目の確認後に編集保存できなかった。候補の改訂番号へ修正。
- 物理削除が失敗した際に削除済みの文章が画面へ残る問題を修正。先に論理削除を画面へ反映し、削除待ちを保持する。
- バックグラウンド移行時に画面が再作成されページ選択・補正を失う問題を修正。画面を保持して覆い、読み取り結果は世代/前景状態で採用を判断する。
- 取込応答断後の再実行に別操作IDを使う問題を修正。原本IDに対応する固定操作IDを使用する。
- カレンダー照合で外部編集後の署名を新基準として採用し得た問題を修正。所有marker・登録先・元署名・pending payloadを照合し、不一致は結果不明のままにする。
- 原本ではなく読み取り文章だけを表示していた確認画面に、端末内原本の表示を追加。
- 鍵回収時の一時的な読取失敗を孤児扱いし得た問題を修正。全対象の確認成功前に鍵を削除しない。
- PDFおよびファイルdescriptorの二重close、処理中ML Kit bitmapの早期解放を修正。

## 外部条件による未確認

本人のAndroid/iPhoneの実機、Google共有カレンダー、端末間同期、LINEへの表示、iPhoneからAndroidへの反映、実学校プリントの精度・所要時間、一般保護者による10〜15分テストは未実施。AndroidとiPhoneを使う予定で共有カレンダーは未設定。Androidテストは別の人へ依頼するため機種・OS版は不明（「おそらく最新」は未確認として扱う）。Apple署名資格は未確認で、署名済みiPhoneアプリの配布は行っていない。

機内モード成功はオンライン漏えい防止の証拠としない。OS providerの登録成功はGoogle/家族/LINE同期完了の証拠としない。バックアップXMLの検査は物理端末移行実演と同一視しない。

## 安全側に残した復旧制限

起動時に暗号保管領域の破損を検出した場合、明示初期化を完了してもnativeの起動失敗状態はプロセス再起動まで保持する。画面の開き直し案内に従い、アプリを終了して再起動するとonboardingへ戻る。自動初期化は行わない。

外部予定の更新が成功した直後に応答が失われた場合、元の署名と現在の予定が異なるため結果不明を維持する。他者の編集を自動採用しない。現行UIはその署名を新基準へ置き換えないため、その後の管理は外部カレンダーで行う。OS登録画面/ICSの結果不明は、本人が外部に保存されていないことを確認した場合のみ未登録へ戻せる。

追加レビューでは、別ページ/別行事の中止・変更が他の予定に伝播しないよう範囲を修正し、回帰を追加した。外部受け渡し停止中のアンケート提出も、ボタンと共有直前の保存設定確認で拒否する。画面の表示だけを共有許可として扱わない。


## 完成バイナリとコンパイル

- Android run 48716333346：`3a7dca82` のrelease APK生成・artifact verifier全検査成功。APK SHA256はbuild報告とverification.jsonで照合。
- iOS run 48716333372：同コミットのunsigned arm64 Simulator Release compile成功。iOSネイティブ実行、署名、実機試験は未実施。
- Android native実行試験 run 48717711977：APK source `3a7dca82`、test source `58be30b`、アプリソースの同一性を検証してAPI30/36で実行し、両方で初回OCR失敗。R8がreflectionから利用するML Kit registrarの引数なしconstructorを除去していた。consumer rulesで明示保持し、旧失敗APKを拒否できるDEX実体検査を追加した。修正後の実行結果は後続runと冒頭の最終判定に記録した。

追加UIレビューで、削除した確認済み候補を再登録可能に見せる表示、削除済み項目の選択残り、抽出項目なし資料の確認待ち漏れを修正。削除の墓標をUIでも反映し、外部送信・再確定のdomain防止策と一致させた。

## 再実行 run 48721027358

`cb1b873` APKのAPI30/36両方で、初回機内モードの実PNG/PDF文字認識、訂正確定・再起動保持、端末カレンダーの登録・更新・削除と独立provider照合が成功した。画像補正の再描画で表示高さが縮み、補正値が画面外へ移動したため品質試験が停止。placeholderの高さを固定し、再描画後に実値を確認する手順へ修正した。

API36は完了した段階のUIDログ監査で本文sentinel/ML Kit初期化失敗0件。API30はlogcatの`--uid`非対応で監視自体が開始できていなかったためFAIL。互換するbinary UID監視方式へ変更し、後続runで確認した。オンライン送信、一時ファイル・削除・異常入力の後半試験は未到達なので、このrunでは実資料配布を許可しない。証跡は `test-logs/parent-beta/native-partial-48721027358.json`。

## 最終候補の追加検査

`c9442e343b5cb9f8fb858cc5ddaaf71ade38ba88` のbuild run `48722927172` は成功。日本語モデル・ML Kit registrarの実体・権限・バックアップ・署名を検査済み。カレンダーのAPI24互換時刻検証はJVMで3件成功。Windowsの既存回帰run `48722927327` も成功。完成APKでの最終操作フローと配布判定は冒頭に記録した。

## 後半試験への進行と公開手順レビュー

run `48726235275` API30は、初回offline・カレンダー登録/更新/削除・画像補正・一時画像回収に続き、破損/暗号化/過大PDF・巨大画像の拒否、ローカルJPEG/PDF取込、撮影/取消、ギャラリー非保存、通常文字サイズのonline OCRが成功した。130%文字サイズでは試験が見出しだけをスクロール先にして本文を画面外に残したため停止。本文自体をスクロール対象に修正した。継続UIDログ監査は3722行、本文sentinel0件。通信counterの最終回収と削除/破損/初期化は未到達のため、このrunは配布許可に用いない。

API36の同runは初回アプリ起動前のADB切断で停止した。端末設定を監視開始前に完了し、20回連続のdevice/root確認を要求するよう修正。監視開始後の接続断を再接続して成功扱いにはしない。

公開前レビューでは、APK digest・実行番号・OS版の照合、JUnitの実testcase件数、workflow種別の照合、配布ディレクトリ全体の許可ファイル検査、Python最適化実行の拒否を追加した。一般公開前にこれらのゲートと実ファイルのダウンロードを検証する。

## 最終形式のAndroid 11実行記録

run `48728917885` attempt 1、test commit `c0dc5f9edc7ace29a2b16fff04070cfa83606b64` のAPI30は全16フロー成功。完成APK SHA256・build run・test commit・実API/ABIの照合も成功。オンラインIPv4/IPv6のapp UID OUTPUTはともに0 packets/0 bytes。ログは857.6秒を連続観測し4378行・本文sentinel0件。原本削除で対象の暗号化object3個を除去、明示初期化後は原本marker/objectとも0。破損時の自動初期化を行わないことも確認した。実証跡は `test-logs/parent-beta/native-api30/`、集計は `native-api30-summary.json`。同runのAPI36はattempt 1で接続切断、attempt 2で画面外の取消ボタンを押す試験の不備により失敗した。取消ボタン自身を表示してから押すよう修正し、同型の7フローも確認した。test `887e214` のrun `48733990365` で両APIを再実行し、冒頭の最終合格記録を得た。

## 両APIの先行全工程試験

run `48728766386`（test `d0588f2`、同じ最終APK `c9442e3`）はAPI30/36とも全16フロー成功。API36の継続ログ監査は1001.0秒・5291行・本文sentinel0件、online app UIDのIPv4/IPv6は0 packets/0 bytes。原本削除・破損保護・明示初期化・再起動も成功した。記録は `test-logs/parent-beta/native-first-full-48728766386.json`。公開ゲート用のrun/API/APK digestをprovenanceへ直接記録する後続形式とは区別して保存する。

## 公開後の取得確認

公開前evidence commit `a902e23`、Pages commit `014e064` の順で反映し、公開URLから4画面と12ファイルを検査した。ブラウザーで取得したAPKのSHA256は固定した最終APKと一致。全ファイルのbytes/hash一致、横はみ出しなし、pageerrorなしを確認。記録は `test-logs/parent-beta/pages-published.json`・`pages-published.png`・`publication.json`。これは物理Androidへのインストール成功を代替するものではない。
