# 保護者向け端末内テスト版 ビルド報告

更新日：2026-12-11（日本時間）。署名付きAndroid APKの全工程試験と公開前ゲートに合格。管理された保護者向けテストへ配布可能と判定した。実機受入、Google家族共有、LINE反映、Apple署名配布は未確認。GitHub Pagesへ公開済みで、公開URLの12ファイルとAPK実ダウンロードの一致も確認した。

## Android成果物

| 項目 | 内容 |
|---|---|
| ブランチ | work/schoolflow-parent-beta（mainへmergeしない） |
| APKの実装ソース | c9442e343b5cb9f8fb858cc5ddaaf71ade38ba88 |
| 完成ビルド | [run 48722927172](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48722927172) 成功 |
| package / version | jp.shijimiworks.schoolflow.preview / 0.2.0 / versionCode 3 |
| ファイル | SchoolFlow-parent-beta.apk、69,274,138 bytes（約69.3 MB） |
| 対応 | Android 7.0以降、arm64-v8a / x86_64。32bit専用端末は対象外 |
| 起動 | standalone release。Metro・PC・通常DB/APIは不要 |
| APK SHA256 | 937aec51e4e7aaf881f8b8117ca4cdd2ad16705bb34de73ec52d50b830626f0b |
| 署名証明書SHA256 | bea92b17b199504f27f25a1f7772bafbad33acbae24ecb1aa546b0f6a34a869c |
| 配布先 | [Android配布ページ](https://shijimiworks-sudo.github.io/shijimiworks-SchoolFlow/parent-beta/)（取得・ハッシュ一致を確認済み） |

[完成APK検査](test-logs/parent-beta/apk-verification.json)で、同梱Hermes、2 ABI、6合成試料、日本語モデル5部品、ML Kit registrarのpublic引数なしconstructor実体、通信権限不在、backup/cloud/D2D除外、非公開カメラ、隔離PDF処理、署名を照合した。ダウンロード後のSHA256も一致。実行試験はこのAPKを固定して行い、後続の試験・説明書コミットによるアプリソース差分がないことを確認する。

## 実装した機能

Androidの端末内撮影、JPEG/PNG・PDFの取込、対象ページ選択、回転・切抜き・傾き調整、日本語文字認識、根拠付き抽出、訂正・確認保存、再起動保持、原本/文章削除、項目削除、初期化を実装した。読み取りは日本語ML Kit 16.0.1の同梱モデル、文章解析は和暦・日付・曜日・時間・期限・金額・持ち物・場所・条件を扱う端末内規則。年不明・曜日矛盾を保護者の確認なしに確定しない。

原本・文章・修正履歴・確定項目・設定はアプリ専用領域のAES-GCMとAndroid Keystoreで保護する。バックアップ/端末移行を除外し、カメラ画像をギャラリーへ自動保存しない。外部OCR/AI/DBや独自サーバーへ資料を送る経路はない。処理中の一時平文と表示画像は専用領域で扱い、処理終了・バックグラウンド移行・次回起動時に回収する。詳しい適用範囲は [個人情報保護設計](LOCAL_DATA_PRIVACY.md) を参照。

カレンダーはAndroid CalendarContract / iOS EventKitを使う。本人が選んだ書込可能な登録先へ、確認済み予定名・日時・終日指定と、明示選択した場所/補足だけを渡す。一括登録、重複候補、結果不明、更新/削除前の外部変更照合、権限拒否、登録先変更、連携解除を実装。OS登録画面とICSは代替手段であり、家族同期成功とは扱わない。

一般保護者向けUI、合成資料による実画面入り12節の説明書、9項目の5段階評価と6自由記述の任意アンケートを用意した。アンケートは自動送信しない。

## 試験結果と範囲

[開発者試験結果](PARENT_BETA_TEST_RESULTS.md) と `test-logs/parent-beta/` に記録を保存する。Windowsの既存回帰 [run 48722927327](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48722927327) は成功。モバイル純粋ロジック90件、native境界/検証器19件、JVM時刻検証3件も成功した。Linux CIの純粋ロジックは89件成功・Windows専用画像再生成1件skip。

[最終native run 48733990365](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48733990365)（test commit `887e214f5429226407ba3728cbea63b85b7c7a03`）で、Android API30/36とも全16フロー成功。初回機内モード、文字認識・訂正保存、カレンダー登録/更新/削除、画像品質、異常入力、ローカルファイル選択、撮影、オンライン通信、文字拡大、原本/項目削除、破損保護、明示初期化・再起動を同じ完成APKで実行した。

両APIでonline app UID OUTPUTはIPv4/IPv6とも0 packets/0 bytes。継続ログ監査はAPI30が875.1秒・4375行、API36が913.7秒・5301行で、本文sentinel/ML Kit初期化失敗は0件。OS同期・Googleサービス・隔離PDF worker等の別UID通信をこのcounterの観測結果へ含めない。

[公開ゲート](test-logs/parent-beta/release-gate.json)はAPK SHA256・source/test commit・build/native run・実API/ABI・全testcase・監視/保存/削除の整合性を照合してPASS。実証跡は `test-logs/parent-beta/native-final-api30/` と `native-final-api36/` に保存した。配布ページの4画面は390px幅で横はみ出しなし、実APKダウンロードhash一致、12公開対象ファイルの取得一致を確認した。

本人のAndroid/iPhone実機、Google共有カレンダーの端末間同期、LINE表示、実学校プリントの精度・処理時間、一般保護者の10〜15分テスト、物理端末のbackup/restore/移行は未実施。API24端末とarm64実機での実行も未確認。エミュレータ・設定検査の結果をこれらの成功へ置き換えない。

## iPhone

Vision/PDFKit/EventKit/Keychainの実装を用意し、[run 48716333372](https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow/actions/runs/48716333372) でunsigned arm64 Simulator Releaseコンパイル成功（source 3a7dca82e7ce9a5b8d97a7d31d6444581bf0b058、Xcode 26.4.1 / 17E202）。その後のiOS nativeソース変更はない。JS出力とnative compileはiPhone実行試験の代わりにはしない。

Apple署名資格・配布profileを利用できていないため、署名済みIPAは作成・配布していない。iOSファイル選択はクラウド自動取得を避けるため停止している。実機撮影、OCR、Keychain、カレンダー操作は未確認。Androidで登録した家族用Googleカレンダーの予定をiPhoneで見る準備は、iPhone版SchoolFlowの配布とは独立して進められる。

## 家族共有を始める準備

AndroidとiPhoneを使う予定だが、Google共有カレンダーは未設定。Androidテストは別の人へ依頼するため機種・OS版は不明であり、最新OSと断定しない。[共有カレンダーの準備手順](PARENT_CALENDAR_SETUP.md)に沿って、別々のGoogleアカウントを使って家族用カレンダーを作成・共有し、相手の招待承諾と両端末の同期を確認する。それぞれのLINEで外部カレンダー表示を設定する。LINEトークルームの共有カレンダーへの直接登録ではなく、公開APIによる直接連携は採用していない。

まず架空の予定で両方向の追加・変更・削除を確認する。パスワードや実プリントを開発者へ送る必要はない。本人操作が必要なのは、アカウント/共有設定と実機での確認である。

## 保護者向け成果物

- [画面付きの使い方](PARENT_TEST_GUIDE.md) / [PDF](PARENT_TEST_GUIDE.pdf)
- [感想・評価](PARENT_TEST_QUESTIONNAIRE.md)
- [共有カレンダーの準備](PARENT_CALENDAR_SETUP.md)
- [OCR設計](LOCAL_OCR_DESIGN.md) / [カレンダー公式調査](CALENDAR_INTEGRATION_RESEARCH.md) / [連携設計](CALENDAR_INTEGRATION_DESIGN.md)

## 不具合修正・試験修正の記録

初回APK（source 3a7dca82、build 48716333346）は生成できたが、実行run 48717711977でML Kit初期化に失敗した。R8がreflection用constructorを除去していたため明示保持し、旧不良APKを拒否するDEX検査を追加した。一般配布していない。

source cb1b873のrun 48721027358では、両APIで実文字認識とカレンダー操作に成功。画像補正中の待機表示の高さが変わり操作位置が移動したため、最終候補c9442e3では高さを固定した。API24で利用できないZoneId依存も既知TimeZone ID検証へ変更し、JVM試験を追加した。

その後の停止は、起動前ADB切断、API30のlogcat --uid非対応、DocumentsUIの繰返し選択、130%文字サイズのスクロール不足に分けて記録した。APKを変更せず試験手順を修正し、最初から再試験する。監視開始後の切断や未到達工程を合格扱いにはしない。

先行buildの最低OS不整合、Swift型変換、成果物回収、最適化XMLの検査器不整合、Maven取得429もログに保持した。署名変更・R8無効化・必須試験の削除によって回避していない。

## Git・公開順序

検証ログと成果物情報を指定フォルダへ保存し、作業ブランチへcommit/pushした後、検査済みAPKと説明書だけをGitHub Pagesのparent-beta配下へ公開する。既存ルートの合成資料デモは保持する。公開後にダウンロードしたAPKのSHA256を再確認し、その記録もcommit/pushする。新規有料契約、ストア一般公開、mainへのmergeは行わない。

## 公開結果

2026-12-11に [Android配布ページ](https://shijimiworks-sudo.github.io/shijimiworks-SchoolFlow/parent-beta/) を公開した。

1. 最終試験ログと配布ページのローカル検査を保存。
2. evidence commit `a902e2334762db7570acc97c8e3d6d9e98ae7394` を作業ブランチへcommit/push。
3. Pages commit `014e064333977ecc3eef094e274371b8af5a3dce` をgh-pagesへpush。
4. Pagesのbuild完了後、公開4画面の390px表示、APKのブラウザーダウンロード、12ファイル全てのbytes/SHA256一致を確認。
5. この公開後記録と [publication.json](test-logs/parent-beta/publication.json)・[pages-published.json](test-logs/parent-beta/pages-published.json) を作業ブランチへ追記。

変更した公開ファイルはparent-beta配下の12個だけ。旧ルートの合成資料専用デモを保持し、mainへmergeしていない。実資料テストは、テスターの端末で先にお試し資料の読み取り・保存・削除を確認し、不要な個人情報を隠して行う。家族同期は共有カレンダーを設定し、両端末とLINEで架空の予定を使って別途確認する。
