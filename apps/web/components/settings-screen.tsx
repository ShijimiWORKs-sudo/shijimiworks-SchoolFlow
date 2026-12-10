"use client";
import { api } from "../lib/api";
import { timeLabel } from "../lib/dates";
import type {
  Consent,
  Household,
  Profile,
  PublicConfig,
  Usage,
} from "../lib/types";
import { DeletionControl } from "./deletion-control";
import { ConsentPanel } from "./import-screen";
import { Feedback, PageHeading, useOperation } from "./shared";

export function SettingsScreen({
  config,
  profile,
  household,
  consents,
  usage,
  onChanged,
  onLogout,
  onHouseholdDeleted,
  onAccountDeleted,
}: {
  config: PublicConfig;
  profile: Profile;
  household: Household | null;
  consents: Consent[];
  usage?: Usage;
  onChanged: () => Promise<void>;
  onLogout: () => Promise<void>;
  onHouseholdDeleted: () => Promise<void>;
  onAccountDeleted: () => Promise<void>;
}) {
  const operation = useOperation();
  const ai = consents.find((consent) => consent.purpose === "ai_processing");
  const analytics = consents.find(
    (consent) => consent.purpose === "optional_analytics",
  );
  async function updateConsent(purpose: Consent["purpose"], accepted: boolean) {
    const consent = consents.find((item) => item.purpose === purpose);
    await api(`/v1/me/consents/${purpose}`, {
      method: "PUT",
      version: consent?.version ?? 1,
      body: {
        accepted,
        notice_version: config.notice_version ?? "v1.0",
        provider_config_version:
          purpose === "ai_processing" ? config.provider_config_version : null,
      },
    });
    await onChanged();
    operation.setMessage(
      accepted ? "同意を保存しました。" : "同意を撤回しました。",
    );
  }
  return (
    <>
      <PageHeading
        eyebrow="SETTINGS"
        title="設定と利用状況"
        description="同意・データ・検証利用枠を管理します。"
      />
      <Feedback error={operation.error} message={operation.message} />
      <div className="settings-columns">
        <div>
          <section className="panel">
            <h2>アカウント</h2>
            <dl className="detail-list">
              <div>
                <dt>表示名</dt>
                <dd>{profile.display_name}</dd>
              </div>
              <div>
                <dt>家庭</dt>
                <dd>{household?.name ?? "家庭を削除済み"}</dd>
              </div>
              <div>
                <dt>現在の接続</dt>
                <dd>
                  {config.mode === "live"
                    ? "実サービス接続モード"
                    : "合成資料専用・ローカル検証"}
                </dd>
              </div>
            </dl>
            <button
              className="button secondary"
              disabled={operation.busy}
              onClick={() => void operation.run(onLogout)}
            >
              ログアウト
            </button>
          </section>
          <ConsentPanel config={config} consent={ai} onChanged={onChanged} />
          {ai?.accepted && (
            <section className="panel">
              <h2>AI処理の同意を撤回</h2>
              <p>
                新しい外部送信と進行中の処理結果の採用を止めます。保存済みの候補の確認・手入力・確定項目の閲覧は続けられます。
              </p>
              <p className="field-note">最終更新：{timeLabel(ai.updated_at)}</p>
              <button
                className="button danger-text"
                disabled={operation.busy}
                onClick={() => {
                  if (
                    window.confirm(
                      "AI処理の同意を撤回し、進行中の解析を停止しますか？",
                    )
                  )
                    void operation.run(() =>
                      updateConsent("ai_processing", false),
                    );
                }}
              >
                AI処理への同意を撤回
              </button>
            </section>
          )}
          <section className="panel">
            <h2>任意の利用計測</h2>
            <p>
              処理時間・件数・エラー分類など、改善に必要な操作情報のみを計測します。資料の本文、タイトル、子ども名、学校名、金額は送信しません。
            </p>
            <p className="consent-status">
              現在：
              <strong>
                {analytics?.accepted ? "同意しています" : "同意していません"}
              </strong>
            </p>
            <button
              className="button secondary"
              disabled={operation.busy}
              onClick={() =>
                void operation.run(() =>
                  updateConsent("optional_analytics", !analytics?.accepted),
                )
              }
            >
              {analytics?.accepted
                ? "利用計測への同意を撤回"
                : "任意の利用計測に同意する"}
            </button>
          </section>
        </div>
        <div>
          {usage && (
            <section className="panel usage-detail">
              <p className="eyebrow">PILOT USAGE</p>
              <h2>14日間の検証利用枠</h2>
              <p>
                {timeLabel(usage.period_start)} 〜<br />
                {timeLabel(usage.period_end)}
              </p>
              <div className="usage-grid">
                <div>
                  <strong>
                    {usage.documents_used}
                    <small> / {usage.document_limit}</small>
                  </strong>
                  <span>使用した文書</span>
                </div>
                <div>
                  <strong>
                    {usage.pages_used}
                    <small> / {usage.page_limit}</small>
                  </strong>
                  <span>使用したページ</span>
                </div>
              </div>
              <dl className="detail-list">
                <div>
                  <dt>処理中の予約</dt>
                  <dd>
                    {usage.documents_reserved}文書 / {usage.pages_reserved}
                    ページ
                  </dd>
                </div>
                <div>
                  <dt>今日の外部処理試行</dt>
                  <dd>
                    {usage.daily_attempts_used} / {usage.daily_attempt_limit}回
                  </dd>
                </div>
                <div>
                  <dt>未完了の取込</dt>
                  <dd>
                    {usage.incomplete_import_count} /{" "}
                    {usage.incomplete_import_limit}件
                  </dd>
                </div>
                <div>
                  <dt>同時解析</dt>
                  <dd>
                    {usage.processing_count} / {usage.processing_limit}件
                  </dd>
                </div>
                {usage.cost_actual_jpy !== undefined && (
                  <div>
                    <dt>外部実費台帳</dt>
                    <dd>{usage.cost_actual_jpy}円</dd>
                  </div>
                )}
              </dl>
              <p className="field-note">
                正常な候補0件も利用枠を消費します。失敗・取消では文書とページの予約を解放しますが、開始済みの1日の試行数は戻りません。検証期間は自動更新されません。
              </p>
              {usage.limit_reason && (
                <p className="notice">
                  新しい解析の利用条件を満たしていません（{usage.limit_reason}
                  ）。閲覧・手入力・削除は利用できます。
                </p>
              )}
            </section>
          )}
          <section className="panel">
            <h2>ヘルプ</h2>
            <details>
              <summary>AIの候補が違うとき</summary>
              <p>
                原文の根拠を確認し、候補のタイトルや日付を修正してください。登録しない候補は選択せずに残せます。
              </p>
            </details>
            <details>
              <summary>日付がわからないとき</summary>
              <p>
                「日付未定」を選び、確認チェックを付けて保存できます。ICSには出力できません。
              </p>
            </details>
            <details>
              <summary>原本と確定項目の削除</summary>
              <p>
                原本だけの削除では確定項目が残ります。受付後ただちにアクセスを止め、通常データは24時間以内、バックアップ残存は35日以内に消去する運用です。
              </p>
            </details>
            <details>
              <summary>利用枠・予算で解析できないとき</summary>
              <p>
                手入力や登録済み内容の閲覧・削除は引き続き使えます。自動の課金や有料プランへの変更はありません。
              </p>
            </details>
            <details>
              <summary>カレンダーに反映されないとき</summary>
              <p>
                ICSの受け取りは保存成功を意味しません。カレンダーでファイルを取り込み、保存を確認してください。SchoolFlowとの自動同期はありません。
              </p>
            </details>
          </section>
          <section className="panel danger-panel">
            <h2>家庭・アカウントの削除</h2>
            <p>
              所有者のアカウントを削除するには、先に家庭を削除してください。検証枠の付与記録は、作り直しによる再付与を防ぐために維持します。
            </p>
            {household && (
              <DeletionControl
                targetType="household"
                targetId={household.id}
                label="家庭と家庭のデータを削除"
                onDeleted={onHouseholdDeleted}
              />
            )}
            <DeletionControl
              targetType="account"
              targetId={profile.id}
              label="自分のアカウントを削除"
              onDeleted={onAccountDeleted}
            />
          </section>
        </div>
      </div>
    </>
  );
}
