# カレンダー連携の検証

`npx tsx --test tests/parent-calendar/*.test.ts` は純粋なペイロード検証。OS provider試験、Google同期、LINE表示、実機の代用にはしない。

`native-compat.test.ts`は自作AndroidカレンダーソースにAPI26のJava日時APIが再混入しないこと、未知timezoneをGMTへ丸めない契約を確認する静的回帰。`CalendarTimeZoneIdsTest.kt`は実際の`java.util.TimeZone`によるUTC/JSTの受入、未知ID・制御文字・長過ぎるIDの拒否をJVMで検証する。Android prebuild後に`apps/mobile/android`で`./gradlew :schoolflow-calendar:testReleaseUnitTest`を実行する。これらはAndroid API24端末上での実行結果を代替せず、最低OSの端末確認は別途記録する。

AGP9ではホスト単体試験が`testBuildType`対象だけに生成されるため、このモジュールだけ`testBuildType = 'release'`を指定する。全プロジェクトのAGPフラグは変更しない。[公式のAGP9既定値変更](https://developer.android.com/build/releases/agp-9-0-0-release-notes)

## Androidネイティブ合成試験

親アプリの明示的なお試し操作から`createSyntheticCalendar({confirmed:true})`を呼ぶ。作られるカレンダーは`ACCOUNT_TYPE_LOCAL`、`SYNC_EVENTS=0`、名称「SchoolFlow お試し専用（共有されません）」に固定する。Googleへのログインは使わず、実家庭のカレンダーに対するadb直接編集も禁止。

1. READ_CALENDAR/WRITE_CALENDAR拒否時に、一覧・登録・更新・削除が拒否されること。プリント管理は続けられること。
2. 許可後にお試し先を作成。一覧のisLocal、account/source、signatureを確認。
3. 一日終日（UTC0時→翌日0時）と、日本時間14～15時の架空予定を明示承認して登録。eventIdとsignatureを得て、verifyEventで再確認。
4. 同じmarker/payloadをもう一度渡してeventIdが増えないこと。別markerで同じ題名・日時を渡すとduplicateで止まること。
5. 正しいexpectedSignatureで日程変更。古いsignature、他marker、他calendarIdで更新／削除できないこと。
6. OSカレンダーまたは試験対象のproviderを合成予定に限定して編集。題名・補足・通知・参加者変更後の古いsignatureによる操作を拒否すること。
7. 予定を外部で削除した場合verifyEventがmissingになること。再登録を自動実行しないこと。
8. 本人の削除確認を経てdeleteEventがdeletedになり、verifyEventでもmissingになること。
9. OS登録画面を開き、保存／中止の両方でunknownを返すこと。登録先や保存有無を勝手に断定しないこと。
10. 機内モードで上記の端末内操作を確認。結果を「Google同期確認済み」と記載しない。

Androidの更新／削除はイベントと付随行を同一applyBatch内でassertし、合わなければconflictにする。エミュレーターのprovider実装でassert操作が拒否される場合も、上書きへフォールバックしない。

## iOS

Xcodeでモジュールをビルドし、iOS 17以降のfull access拒否／許可、終日・日本時間、同marker、外部編集、EventKitUIの保存／中止を確認する。iOS 16.4互換では旧権限とEventKitUIの必要な説明文字列も確認する。ローカルsourceが存在しない場合、合成テスト先作成はCALENDAR_LOCAL_TEST_UNAVAILABLEとなり、iCloudにテスト用カレンダーを勝手に作らない。

EventKitには原子的CASがなく、refresh直後の外部競合窓が残る。ソース／イベント識別子やURL markerの同期後の保持は実Googleカレンダーで別途確認する。

## 家族共有の受入試験（本人の端末で未実施）

[設定手順](../../docs/PARENT_CALENDAR_SETUP.md)で別アカウントのGoogle共有カレンダーを用意し、Android→iPhone、iPhone→Android、LINE外部表示、変更、削除、オフラインからの復帰、両親が同じお試しプリントを読み取る重複候補表示を記録する。児童名・学校名・原文・アカウント識別情報を試験ログやスクリーンショットへ残さない。確認用の架空予定だけを使用する。
