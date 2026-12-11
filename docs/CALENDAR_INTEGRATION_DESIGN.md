# 端末カレンダー連携設計

確認日：2026-12-11。対象要件：PARENT_BETA_INSTRUCTION_v1.0の8・9・14節。実装境界：`apps/mobile/modules/schoolflow-calendar/`。UIと暗号化保存・操作記録は親アプリの担当。

## 処理経路

```mermaid
flowchart LR
  A[端末内の確認済み項目] --> B[保護者が予定名・日時・登録先を確認]
  B --> C[暗号化された操作記録を先に保存]
  C --> D[選択したOSカレンダーに照合して登録]
  D --> E[端末内の登録結果を再読込]
  D --> F[OSがGoogle共有カレンダーへ同期]
  F --> G[もう一方の端末]
  G --> H[各自のLINE外部カレンダー表示]
```

Eまではアプリで確認できる。F～Hはアプリから保証せず、両親の実機で確かめる。SchoolFlow独自の月間・週間カレンダーは追加しない。AndroidのINTERNET権限は追加しない。同期先へ保存されることを初回設定と毎回の確認画面に示す。

## 公開インターフェース

正本は [types.ts](../apps/mobile/modules/schoolflow-calendar/types.ts)。`index.ts`は`SchoolFlowCalendarBridge`をdefault exportする。

| 操作 | 入出力と制約 |
| --- | --- |
| getPermission / requestPermission | status: granted / denied / undetermined。requestは保護者が連携操作を開始した後だけ。拒否してもプリントの端末内管理は利用できる。 |
| listCalendars | 書込可能な登録先だけ。id、title、accountName、accountType、owner、sourceId、sourceName、isLocal、signature。予定本文の一覧取得は行わない。 |
| findDuplicates | 選択先と署名、題名・開始・終了・終日。開始前後1日の狭い範囲で同題名候補を返す。最大202件を超える元候補は安全側のエラー。 |
| createEvent | 選択先、UUID marker、承認済payload、confirmed:true。既存markerを確認し、重複候補がある場合はduplicateで止める。明示確認後のみallowDuplicate:true。 |
| verifyEvent | calendarId + eventId + marker。verified / missing / conflict。存在だけで現在の編集内容への一致は保証しないため、保存層でもsignatureを比較する。 |
| updateEvent / deleteEvent | 上記識別情報にexpectedSignatureとconfirmed:trueを追加。自アプリのmarkerがない予定や外部で変更された予定はconflict。 |
| openRegistration | 承認済payloadとconfirmed:true。OSの予定登録画面を開く。戻り値は保存・中止にかかわらずunknown。 |
| createSyntheticCalendar | confirmed:trueの独立したお試し操作のみ。Googleへ同期しない端末内カレンダーを作る。家族共有の登録先と誤認させない。 |

Androidはカレンダーのaccount／ownerをOSから取得する。iOS EventKitはGoogleのメールアドレスや所有者を確実に取得する公開APIを持たないため、source title/idを表示し、ownerは空文字とする。曖昧な表示名が複数ある場合、保護者にOSカレンダーでの確認を促す。アプリが適当なデフォルト登録先を自動選択しない。

## 最小ペイロード

`title`（最大120文字）、`startMs`、`endMs`、`allDay`、`timeZone`が必須。場所は`locationApproved:true`、補足は`notesApproved:true`の場合だけ渡す。場所200文字、補足1000文字まで。原文・根拠・児童名・画像URI・PDF・支払明細等のフィールドはallowlistから排除する。予定名自体に個人情報が含まれないかは登録確認画面で保護者が確認する。

日時は2000年～2100年、終了は開始より後、長さ366日以内。日付未定や終了未補完はカレンダーへ出さない。終日はUTCの0時～排他的終了日0時、`timeZone:'UTC'`。時刻ありは入力の日本時間をUTC epoch millisecondsへ変換し、`timeZone:'Asia/Tokyo'`を渡す。暗黙の1時間後補完は行わない。

## 状態と再試行

保存層はネイティブ呼出より先に操作UUID、対象項目version、登録先signature、承認済payloadを暗号化保存する。返却後にeventId・marker・signatureを確定する。途中でアプリが終了した場合はunknownを残す。

| 状態 | 表示の意味 | 次の操作 |
| --- | --- | --- |
| 未登録 | 端末カレンダーへの登録をしていない | 内容・送信先を確認して登録 |
| registered / updated | 端末カレンダーの対象予定を再読込して確認済み | 他端末・LINE反映は別途確認 |
| duplicate | 同じ題名で近い日時の候補あり | 新規登録を止め、保護者が比較 |
| conflict | 登録先変更、外部編集、対象不一致など | 自動上書き・削除を止める |
| unknown | 保存後の通信／プロセス中断やOS画面から戻った等 | 再照合。確認せず追加を繰り返さない |
| deleted | 端末の対象イベントが見つからないことを確認 | Google/他端末への削除反映は別途確認 |

AndroidはCUSTOM_APP_PACKAGEとCUSTOM_APP_URIにopaque UUIDを入れ、選択カレンダー内のmarker一致を新規登録前に照合する。原文由来情報をmarkerへ入れない。iOSはevent.urlをmarkerに用い、開始前後1日の範囲で確認する。同期先がmarkerを保存しない、またはイベントが範囲外へ移動した可能性がある場合、unknownからの無条件再作成を許可しない。Google側までの冪等性は保証できない。

複数予定の登録は、確認済み項目ごとの操作として逐次実行する。OSカレンダーには家族の変更もあり得るため、途中失敗時に成功済みイベントを無断でロールバック削除しない。失敗／不明の項目だけを明示する。

## 外部編集の保護

署名は対象イベントの題名・日時・終日・場所・補足・marker・カレンダー・繰返し等に加え、通知と参加者の変更も含める。付随情報は対象予定について一時的にハッシュ化するだけで、UI返却、ログ、アプリの保存データへコピーしない。

Androidはイベントと付随行をassert queryで比較し、同じ`applyBatch`内で更新／削除する。iOSはEventKitのrefreshと署名比較後に単一イベントのsave/removeを行う。EventKitには同等の原子的比較更新がないため競合の小さな時間窓が残り、実機で検証する。繰返しへ変更された予定はこのベータで上書きしない。

原本削除は外部予定を削除しない。連携解除は今後の登録先／同意を解除し、Googleアカウントや既存予定を削除しない。外部予定を消す場合は対象の題名・日時・登録先を表示し、別の確認操作にする。

## 権限とビルド統合

ローカルExpo Moduleは`apps/mobile/modules/`からautolinkingする。SDK 58の`expo-module-gradle-plugin`とExpoModulesCoreを使用。Android manifestはREAD_CALENDAR、WRITE_CALENDAR、ACTION_INSERTのintent queryだけを追加する。リマインダー／連絡先／インターネット権限を要求しない。

Android最低API24との互換性のため、タイムゾーン検証にはAPI26追加の`java.time.ZoneId`を使用しない。API1から存在する`TimeZone.getAvailableIDs()`の集合に含まれるIDだけを受け入れ、未知IDを暗黙にGMTへ変換しない。現在のUIが渡すIDは`UTC`と`Asia/Tokyo`。端末の古いタイムゾーンデータにないIDは安全側で拒否する。新しいAPIを使うためだけのcore library desugaringは追加しない。[Android ZoneId](https://developer.android.com/reference/java/time/ZoneId.html)、[Android TimeZone](https://developer.android.com/reference/kotlin/java/util/TimeZone)

iOS app.configのInfo.plistへ次を追加する（root担当）：

```json
{
  "NSCalendarsFullAccessUsageDescription": "確認した予定を選んだカレンダーへ登録し、重複や変更を確認するために利用します。",
  "NSCalendarsUsageDescription": "確認した予定の登録、重複や変更の確認にカレンダーを利用します。"
}
```

iOS 16系のEventKitUIが連絡先表示を必要とする環境では、Appleの権限説明に従う追加対応が必要になり得る。予定の招待者追加はアプリの機能に含めない。iOS 17以降の登録画面はOSの別プロセスで表示される。iOS最低バージョン16.4をpodspecに設定。

## 検証境界

`tests/parent-calendar/payload.test.ts`は最小ペイロード、個人情報フィールドの排除、個別の場所／補足承認、終日排他的終了、日本時間、サイズ／制御文字、同題名正規化を検証する。これはネイティブ動作やGoogle同期の証拠ではない。

ネイティブ合成試験の手順は [tests/parent-calendar/README.md](../tests/parent-calendar/README.md)。実Googleカレンダーの準備、両OS・LINEの反映は [PARENT_CALENDAR_SETUP.md](PARENT_CALENDAR_SETUP.md)。Google未設定の本人端末で、本人の操作なく成功済みと扱わない。コンパイル・エミュレーター・実機・外部同期の結果を別々に試験報告へ残す。
