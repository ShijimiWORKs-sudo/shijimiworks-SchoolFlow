# モバイル確認版の試験結果

確認日: 2026-12-10（日本時間）。合成資料だけを使用し、通常P0家庭・利用枠には接続していません。

| 範囲 | 結果 |
|---|---|
| root / mobile TypeScript、ESLint | PASS |
| モバイル単体・永続化adapter・入力境界・合成資料 | 24/24 PASS |
| 既存P0単体（日付/ICS、取込、Worker） | 30/30 PASS |
| APK検査器の異常系 | 5/5 PASS。APK実物の検証とは別 |
| 既存Next.js production build・契約 | PASS |
| Expo SDK互換 `expo install --check` | PASS |
| Expo Doctor | 19/20。Web React 19.3.1 / mobile 19.3.0の重複警告1件。Metroでmobile側へ固定 |
| Android / iOS JS・asset出力 | PASS。最新ソース18件一致、各6素材SHA256一致、Hermes bytecode 99、各React 19.3.0単一copy・renderer版一致 |
| Android署名済みrelease APK | クラウドビルド準備済み、結果追記待ち |
| Androidエミュレータ機内モード試験 | 実行待ち。本人端末の合格とは区別 |
| iOS native / ad hoc署名 | 未実行。Expoログイン・Apple資格・端末登録未確認 |
| 本人Android / iPhone実機 | 両OS未実施。機種・OS・build ID・結果は本人確認後に追記 |

保存、再読込、二重操作、書込失敗、schema移行、破損/将来版の保全、明示初期化、削除後の再送による復活防止、選択候補だけの確定、実在日付、原文根拠、Node BufferなしのICSを自動試験しました。画面の文字拡大・OS共有・バックグラウンド復帰・PC停止後の起動は、実際に実行した範囲を後段の結果で区別します。

PDFページのbyte単位再描画試験1件はWindows専用です。非埋込フォントのOS差による結果を混同しないため、Linuxでは理由付きskipとし、配布済み素材のSHA256・原文・ページ対応検査は全OSで実行します。

業務ソースの依存グラフ、live/任意入力/通信経路の不在、Expo設定、EASアップロード除外を静的検査しました。静的検査はOS全体の通信監査ではありません。APKでは署名・権限・embedded Hermes・合成6素材のハッシュを別途検査します。

依存監査はhigh/critical 0、moderate 3（Expo→fingerprint→minimatchの同一依存経路）です。推奨修正がExpo 52への破壊的変更となるため適用していません。ビルド用依存の既知警告として残し、更新時に再確認します。wsは互換8.23.2へ固定しました。

本人が行う最重要の機内モード受入手順・記録欄は [MOBILE_INSTALL.md](MOBILE_INSTALL.md)、成果物とビルド元コミットは [MOBILE_BUILD_REPORT.md](MOBILE_BUILD_REPORT.md) を参照してください。今回の結果はP1全体・実AI精度・20家庭需要の達成を意味しません。
