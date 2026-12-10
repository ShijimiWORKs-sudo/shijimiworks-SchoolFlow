# セキュリティの境界

秘密・実学校資料・個人情報をIssueや一般ログへ添付しないでください。報告は再現条件、合成入力、相関ID、影響する操作だけにします。

- 認証は署名検証とAuthの現状態、DB session期限・失効・現在所属を照合します。
- sf/sf_private schemaをSupabaseの公開Data APIへ追加しません。API/Worker用LOGINへsf_opsやBYPASSRLSを与えません。
- private Storage、原本・ICSは認証API経由です。削除後の旧URLは失効します。
- 外部AIへ資料内の命令を実行させるtoolを渡しません。選択ページだけを送ります。
- localモードはループバックとSHA-256一致の合成資料専用です。実OCR/メール認証の代替保証ではありません。
- liveモードには隔離parser、サービス契約・同意、専用秘密管理、監視、独立削除journalと復旧試験が必要です。

脆弱性検査や試験のPASSは未知の欠陥がないことを保証しません。実施範囲はdocs/IMPLEMENTATION_STATUS.mdを参照してください。
