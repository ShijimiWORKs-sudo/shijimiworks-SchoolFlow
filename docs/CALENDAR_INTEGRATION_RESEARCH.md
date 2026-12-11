# カレンダー連携調査

確認日：2026-12-11（日本時間）。対象：一般保護者向け端末内処理ベータ。

採用は **SchoolFlow → OSカレンダー → Google共有カレンダー → 両親の端末 → 各自のLINE外部カレンダー表示**。SchoolFlowのAndroidアプリにINTERNET権限を追加しない。Googleへの同期は別アプリ／OSの責任で行われるため、SchoolFlowの端末内書込成功と、他端末・LINEへの反映成功は別の状態として説明する。実Googleアカウント、Android/iPhone間、LINE表示の確認は本人の端末で未実施。

## 比較と採用理由

| 方式 | 判断 | 権限・費用・制限 |
| --- | --- | --- |
| Android CalendarContract / iOS EventKit | 採用 | カレンダーへの明示的な読書き許可。SDK/API呼出の従量課金なし。別途利用するGoogle/通信契約は利用者側。端末内カレンダーが未設定なら登録先はない。 |
| Expo Calendar | 調査済み、今回の直接依存にはしない | SDK 58で両OSとOS編集画面に対応。今回必要な書込前署名照合、対象予定だけの読み取り、Androidの原子的な照合付き変更を限定ローカルExpo Moduleで実装する。 |
| Google Calendar API | 将来の代替設計。今回未実装 | ネットワーク、OAuth公開設定・審査・トークン管理が必要。現段階で採用すると「アプリ本体の通信なし」の検証対象が拡大する。 |
| OS登録画面 | 代替として実装 | 利用者がOS画面で最終登録。画面を閉じても保存先／保存有無は確定せず、結果不明として再確認する。 |
| ICS | 既存の補助手段を維持 | ファイル受渡しだけでは保存成功・家族共有完了にならない。再取込の重複に注意。 |
| LINEトークルームへの直接登録 | 不採用 | 公式公開APIリファレンスにカレンダーCRUD APIを確認できなかった。不存在の永久保証ではなく確認日時点の調査結果。非公開APIや画面自動操作は使わない。 |

[Expo Calendar SDK 58](https://docs.expo.dev/versions/latest/sdk/calendar/) は端末の予定／OS編集画面を扱うライブラリで、Googleアカウントの同期サービスを提供するものではない。標準カレンダーへの直接アクセスと登録画面を開く方式の違いは [Android Calendar Provider](https://developer.android.com/identity/providers/calendar-provider) と [Apple EventKit / EventKitUI](https://developer.apple.com/documentation/eventkit/accessing-calendar-using-eventkit-and-eventkitui) に基づく。

## LINEの意味と条件

LINEの公式ヘルプは、OS標準カレンダーと連携した他サービスの予定をLINEに表示でき、元の予定の更新も反映されると説明している。ただし外部カレンダー表示は本人用であり、LINEトークルームの共有カレンダーとは別である。両親はGoogle上で同じカレンダーを共有し、それぞれの端末に同期させたうえで、それぞれのLINEで端末カレンダーとの同期・表示を有効にする。[LINEカレンダー公式ヘルプ](https://help.line.me/line/smartphone?contentId=200002132&lang=ja)

トークルームの予定作成・招待と、他サービスの予定の取込は別の操作として案内されている。画面や必要バージョンは更新されるため、実機テスト時に案内の現行版も確認する。[LINE使い方ガイド](https://guide.line.me/ja/services/line-calendar.html)

調査範囲は [Messaging APIの公式エンドポイント一覧](https://developers.line.biz/ja/reference/messaging-api/) と上記ヘルプ。メッセージ送信APIをカレンダー登録APIの代用として扱わない。

## Google共有カレンダー

一方の保護者が新しい家族用カレンダーを作り、もう一方のGoogleアカウントへ予定を変更できる権限で共有する。相手が招待を受け、両端末のOSカレンダーへ同期する。職場・学校アカウントは管理者の共有制限を受けることがある。全世界への公開やGoogleアカウント自体の共用は不要。[Googleの共有手順](https://support.google.com/calendar/answer/37082?hl=ja)

iPhoneではGoogle Calendarアプリに見えていても、AppleのOSカレンダーとの同期設定が別途必要になる。共有カレンダーが出ない場合はGoogleの同期対象の選択も確認する。[Appleカレンダーとの同期](https://support.google.com/calendar/answer/99358?hl=ja&co=GENIE.Platform%3DiOS)

本人向けの設定順序は [PARENT_CALENDAR_SETUP.md](PARENT_CALENDAR_SETUP.md)。ログインや他者への招待をエージェントが代行して実施したという記録はない。

## 最小権限と公開条件

Androidの直接操作はREAD_CALENDARとWRITE_CALENDARを必要とする。CalendarContractはAPI 14以降のAPIで、今回のアプリが採用するExpo/RNの最低OS以上で使う。終日はUTCの0時、終了は翌日0時の排他的区間。予定作成時に必須の日時・カレンダー・タイムゾーンを設定する。[Events仕様](https://developer.android.com/reference/android/provider/CalendarContract.Events)

iOSの直接操作は登録先選択・重複照合・変更保護のため読書きアクセスを必要とする。iOS 17以降ではfull accessを明示的に要求し、Info.plistにNSCalendarsFullAccessUsageDescriptionを追加する。iOS 16系の互換用にNSCalendarsUsageDescriptionも必要。書込専用権限だけでは今回の照合機能を満たせない。リマインダー権限は要求しない。[Event store権限](https://developer.apple.com/documentation/eventkit/accessing-the-event-store)

Google APIへ将来切り替える場合、既存の共有カレンダーへの登録には`calendar.events`と登録先一覧の`calendar.calendarlist.readonly`を候補とする。所有カレンダー限定の`calendar.events.owned`では、相手所有の共有カレンダーへ書ける要件を満たさない。広い`calendar`権限や共有ACLの変更権限は不要。利用者が選んだカレンダーだけをアプリで操作する追加制限が必要。[Google OAuth scopes](https://developers.google.com/workspace/calendar/api/auth)

モバイル向けOAuthを用い、利用者の明示同意、アプリ識別情報、認証コード保護、端末の保護領域へのトークン保存を設計する。クライアントシークレット／サービスアカウント秘密鍵はアプリへ埋め込まない。現在の実装にOAuthクライアント、秘密鍵、トークン、Google API呼出は存在しない。[Google認証のプラットフォーム別案内](https://developers.google.com/identity/protocols/oauth2/native-app)

External/Testingでは最大100テストユーザー、通常のCalendar権限を含むテスト認証・refresh tokenは7日で失効する。一般公開で未承認の機微な権限を求める場合には警告・利用者上限・審査条件がある。一般保護者へ配るため、個人1アカウントだけに限定されるPersonalモードは採用理由にならない。[Google OAuth Audience](https://support.google.com/cloud/answer/15549945)

## API代替時の費用と安定性

確認日時点の公式説明ではCalendar APIのStandard Tierは課金なしで上限超過を制限する方式。毎分の制限はプロジェクト10,000件、ユーザー／プロジェクト600件。Scaled Tierの課金開始は2027-04-01と案内されている。旧来の「APIは無条件に無料」という記述を転用しない。今回このAPIを呼ばないため、SchoolFlowとしてのGoogle API請求は発生しない。[現行のAPI quota](https://developers.google.com/workspace/calendar/api/guides/quotas)

将来のAPI方式では、確認済み予定の最小フィールドのみ`events.insert`へ送り、共有カレンダー単位の安定したイベントID、既存照合、etag付き更新、指数バックオフを設計する。APIがあっても両親が別々に読み取ったプリントから同一予定と認定する処理は別途必要。[イベント登録仕様](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert)

## 実装上の限界

CalendarContract/EventKitのローカル書込は、Google同期の完了、他端末への到着、LINE表示を証明しない。オフラインでもOS側に予定が保存され、後日OSが同期する場合がある。SchoolFlowでの連携解除は既存のGoogle予定やOSの同期を取り消さない。

Androidは対象イベントと付随通知／参加者の照合を同一provider transaction内で行う。iOS EventKitは原子的な条件付き更新APIを公開していないため、変更直前のrefreshと署名比較を行うが、その直後の外部編集競合までは完全に排除できない。OSや同期によってイベント識別子・独自マーカーが変化／失われた場合は、自動的に別イベントを上書きせず結果不明／競合へ戻す。両端末間の完全な重複排除は保証しない。
