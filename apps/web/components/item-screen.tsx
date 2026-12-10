"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import {
  actionDate,
  dateLabel,
  fromLocalInput,
  timeLabel,
  tokyoDate,
} from "../lib/dates";
import { emptyAction, typeLabels, type Item } from "../lib/types";
import { ActionEditor } from "./action-editor";
import { DeletionControl } from "./deletion-control";
import { Feedback, PageHeading, useOperation } from "./shared";

export function ManualScreen({
  onSaved,
  onBack,
}: {
  onSaved: (item: Item) => Promise<void>;
  onBack: () => void;
}) {
  const operation = useOperation();
  const [value, setValue] = useState(emptyAction);
  const key = useRef("");
  const dirty = JSON.stringify(value) !== JSON.stringify(emptyAction());
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("schoolflow-draft-change", { detail: dirty }),
    );
    const leave = (event: BeforeUnloadEvent) => {
      if (dirty) event.preventDefault();
    };
    window.addEventListener("beforeunload", leave);
    return () => {
      window.removeEventListener("beforeunload", leave);
      window.dispatchEvent(
        new CustomEvent("schoolflow-draft-change", { detail: false }),
      );
    };
  }, [dirty]);
  return (
    <>
      <button className="button text back-button" onClick={onBack}>
        ← 一覧へ
      </button>
      <PageHeading
        eyebrow="MANUAL ENTRY"
        title="手入力で追加"
        description="AIを使わず、確認した内容を家庭の一覧へ登録します。"
      />
      <form
        className="panel manual-form"
        onSubmit={(event) => {
          event.preventDefault();
          void operation.run(async () => {
            key.current ||= crypto.randomUUID();
            const saved = await api<Item>("/v1/items", {
              method: "POST",
              body: { client_item_key: key.current, value },
            });
            window.dispatchEvent(
              new CustomEvent("schoolflow-draft-change", { detail: false }),
            );
            await onSaved(saved);
          });
        }}
      >
        <Feedback error={operation.error} />
        <ActionEditor
          value={value}
          onChange={setValue}
          disabled={operation.busy}
        />
        <div className="form-footer">
          <button className="button primary" disabled={operation.busy}>
            {operation.busy ? "保存中…" : "内容を確認して追加"}
          </button>
        </div>
      </form>
    </>
  );
}

type CalendarPreview = {
  item_id: string;
  item_version: number;
  title: string;
  notes: string;
  all_day: boolean;
  start_date: string | null;
  end_date_exclusive: string | null;
  start_at: string | null;
  end_at: string | null;
  requires_end_confirmation: boolean;
};
export function ItemScreen({
  item,
  onBack,
  onDeleted,
  onOpenDocument,
}: {
  item: Item;
  onBack: () => void;
  onDeleted: () => Promise<void>;
  onOpenDocument: (id: string) => void;
}) {
  const operation = useOperation();
  const [preview, setPreview] = useState<CalendarPreview | null>(null);
  const [allDay, setAllDay] = useState(false);
  const [endDate, setEndDate] = useState("");
  const [endAt, setEndAt] = useState("");
  const [title, setTitle] = useState(item.value.title);
  const [notes, setNotes] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [handed, setHanded] = useState(false);
  const retentionRemaining = item.retention_until
    ? Date.parse(item.retention_until) - Date.now()
    : Number.POSITIVE_INFINITY;
  const retentionSoon =
    retentionRemaining > 0 && retentionRemaining <= 30 * 24 * 60 * 60 * 1000;
  function exportText() {
    const value = item.value;
    const lines = [
      "SchoolFlow 確定項目",
      `タイトル：${value.title}`,
      `種類：${typeLabels[value.type]}`,
      `日時：${actionDate(value)}`,
      `対象：${value.scope === "household" ? "家庭全体" : "対象未定"}`,
      `状態：${{ open: "未着手", in_progress: "対応中", done: "完了", cancelled: "取消" }[value.status]}`,
      `説明：${value.description}`,
      `条件：${value.condition_text}`,
      `元の日付表現：${value.date_expression}`,
      ...(value.type === "material"
        ? [
            `必要日：${dateLabel(value.required_on)}`,
            `準備日：${dateLabel(value.prepare_on)}`,
          ]
        : []),
      ...(value.type === "payment"
        ? [
            `金額：${value.amount_jpy === null ? "不明" : `${value.amount_jpy}円`}`,
            `金額の単位：${{ per_child: "1人分", household_total: "家庭合計", unknown: "不明", not_applicable: "該当なし" }[value.amount_basis]}`,
            `支払方法：${value.payment_method_note}`,
          ]
        : []),
      ...value.checklist.map(
        (entry) => `${entry.completed ? "完了" : "未完了"}：${entry.label}`,
      ),
      `確定日時：${timeLabel(item.confirmed_at)}`,
      `保存期限：${timeLabel(item.retention_until)}`,
      "",
      "原文の最小限の根拠",
      ...item.evidence.map(
        (evidence) =>
          `取込${evidence.page_number}ページ（元${evidence.source_page_number}ページ）：${evidence.excerpt}`,
      ),
    ];
    const url = URL.createObjectURL(
      new Blob(["\uFEFF", lines.join("\r\n")], {
        type: "text/plain;charset=utf-8",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "schoolflow-item.txt";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  useEffect(() => {
    setPreview(null);
    setTitle(item.value.title);
    setNotes("");
    setAccepted(false);
    setHanded(false);
  }, [item.id, item.value.title]);
  async function prepare() {
    const next = await api<CalendarPreview>(
      `/v1/items/${item.id}/calendar-preview`,
    );
    setPreview(next);
    setAllDay(next.all_day);
    setTitle(next.title);
    setNotes(next.notes);
    setAccepted(false);
  }
  async function exportIcs() {
    const exported = await api<{
      id: string;
      version: number;
      ics_text: string;
    }>(`/v1/items/${item.id}/calendar-exports`, {
      method: "POST",
      version: item.version,
      body: {
        mode: "ics",
        platform: "web",
        options: {
          presentation: allDay ? "all_day" : "original",
          confirmed_end_date: endDate || null,
          confirmed_end_at: endAt ? fromLocalInput(endAt) : null,
          title,
          notes,
        },
        acknowledge_duplicate_possible: true,
      },
    });
    const url = URL.createObjectURL(
      new Blob([exported.ics_text], { type: "text/calendar;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "schoolflow.ics";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setHanded(true);
    await api(`/v1/calendar-exports/${exported.id}/result`, {
      method: "POST",
      version: exported.version,
      body: { platform: "web", result: "handed_off" },
    });
  }
  return (
    <>
      <button className="button text back-button" onClick={onBack}>
        ← 確定一覧へ
      </button>
      <PageHeading eyebrow="CONFIRMED ITEM" title={item.value.title}>
        <span className={`type-badge ${item.value.type}`}>
          {typeLabels[item.value.type]}
        </span>
      </PageHeading>
      <Feedback error={operation.error} />
      {retentionSoon && (
        <section className="notice" aria-label="保存期限の案内">
          <h2>保存期限が近づいています</h2>
          <p>
            この項目と保存済みの根拠は、{timeLabel(item.retention_until)}
            に保存期限を迎え、削除予定です。必要な内容を期限前に保存してください。
          </p>
          <button className="button secondary" onClick={exportText}>
            確定内容をテキストで受け取る
          </button>
          <p className="field-note">
            端末に渡したコピーの保存先は、端末側で確認してください。日付のある項目は下のICS出力も利用できます。
          </p>
        </section>
      )}
      <section className="panel item-detail">
        <p className="item-date">{actionDate(item.value)}</p>
        <dl className="detail-list">
          <div>
            <dt>対象</dt>
            <dd>
              {item.value.scope === "household" ? "家庭全体" : "対象未定"}
            </dd>
          </div>
          <div>
            <dt>状態</dt>
            <dd>
              {
                {
                  open: "未着手",
                  in_progress: "対応中",
                  done: "完了",
                  cancelled: "取消",
                }[item.value.status]
              }
            </dd>
          </div>
          {item.value.type === "material" && (
            <>
              <div>
                <dt>必要日</dt>
                <dd>{dateLabel(item.value.required_on)}</dd>
              </div>
              <div>
                <dt>準備日</dt>
                <dd>{dateLabel(item.value.prepare_on)}</dd>
              </div>
            </>
          )}
          {item.value.type === "payment" && (
            <>
              <div>
                <dt>金額</dt>
                <dd>
                  {item.value.amount_jpy === null
                    ? "未記載・不明"
                    : `${item.value.amount_jpy.toLocaleString("ja-JP")}円`}{" "}
                  ·{" "}
                  {
                    {
                      per_child: "1人分",
                      household_total: "家庭合計",
                      unknown: "単位不明",
                      not_applicable: "",
                    }[item.value.amount_basis]
                  }
                </dd>
              </div>
              <p className="field-note">
                支払状態は利用者の記録です。送金を行う機能ではありません。
              </p>
            </>
          )}
          {item.value.condition_text && (
            <div>
              <dt>条件</dt>
              <dd>{item.value.condition_text}</dd>
            </div>
          )}
          {item.value.description && (
            <div>
              <dt>説明</dt>
              <dd>{item.value.description}</dd>
            </div>
          )}
          <div>
            <dt>確定日時</dt>
            <dd>{timeLabel(item.confirmed_at)}</dd>
          </div>
        </dl>
        {item.evidence?.length > 0 && (
          <div className="evidence">
            <h3>原文の根拠</h3>
            {item.evidence.map((evidence, index) => (
              <div key={index}>
                <blockquote>{evidence.excerpt}</blockquote>
                <p className="field-note">
                  取込 {evidence.page_number}ページ（元{" "}
                  {evidence.source_page_number}ページ）
                </p>
              </div>
            ))}
          </div>
        )}
        {item.source_document_id && (
          <>
            <p className="field-note">
              {item.original_state === "available"
                ? "取り込んだ資料と対応しています。"
                : "原本は削除済み、削除受付済み、または保存期限切れです。"}
            </p>
            <button
              className="button secondary"
              onClick={() => onOpenDocument(item.source_document_id!)}
            >
              元の資料を確認する
            </button>
          </>
        )}
      </section>
      <section className="panel calendar-panel">
        <h2>カレンダーへ渡す</h2>
        <p>
          確定した内容のコピーをICS形式で作成します。SchoolFlowでの変更は、出力後のカレンダーと自動同期されません。
        </p>
        {item.value.date_mode === "unknown" ? (
          <p className="notice">日付未定のため、ICSへ出力できません。</p>
        ) : !preview ? (
          <button
            className="button primary"
            disabled={operation.busy}
            onClick={() => void operation.run(prepare)}
          >
            ICSの内容を確認する
          </button>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void operation.run(exportIcs);
            }}
          >
            <label className="field">
              <span>
                出力するタイトル <small>必須</small>
              </span>
              <input
                value={title}
                required
                maxLength={120}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            <label className="field">
              <span>出力するメモ</span>
              <textarea
                value={notes}
                maxLength={500}
                rows={3}
                onChange={(event) => setNotes(event.target.value)}
              />
            </label>
            <p className="field-note">
              個人名・金額などの内容を確認してください。原本へのURLは含めません。
            </p>
            <label className="check-row">
              <input
                type="checkbox"
                checked={allDay}
                disabled={preview.all_day}
                onChange={(event) => setAllDay(event.target.checked)}
              />
              <span>日付だけの「終日」として渡す</span>
            </label>
            <p>
              {allDay
                ? dateLabel(
                    preview.start_date ??
                      item.value.start_date ??
                      item.value.due_date ??
                      tokyoDate(item.value.start_at),
                  )
                : timeLabel(preview.start_at)}
            </p>
            {(preview.requires_end_confirmation ||
              (allDay && !preview.all_day)) && (
              <div className="notice">
                <p>
                  原文の終了が未設定です。外部出力用の終了をあなたが指定してください。原本由来の値としては保存しません。
                </p>
                {allDay ? (
                  <label className="field">
                    <span>
                      最終日 <small>必須</small>
                    </span>
                    <input
                      type="date"
                      required
                      value={endDate}
                      onChange={(event) => setEndDate(event.target.value)}
                    />
                  </label>
                ) : (
                  <label className="field">
                    <span>
                      終了日時（日本時間） <small>必須</small>
                    </span>
                    <input
                      type="datetime-local"
                      required
                      value={endAt}
                      onChange={(event) => setEndAt(event.target.value)}
                    />
                  </label>
                )}
              </div>
            )}
            <label className="check-row">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(event) => setAccepted(event.target.checked)}
                required
              />
              <span>
                内容と日時を確認しました。再度の取込でカレンダーに重複が生じることと、自動同期されないことを確認しました。
              </span>
            </label>
            <button
              className="button primary"
              disabled={operation.busy || !accepted}
            >
              ICSファイルを受け取る
            </button>
          </form>
        )}
        {handed && (
          <div className="feedback success" role="status">
            <span>
              ICSファイルをブラウザーへ渡しました。カレンダーへの取込と保存は、カレンダー側で確認してください。
            </span>
          </div>
        )}
      </section>
      <section className="panel">
        <h2>この項目を削除</h2>
        <DeletionControl
          targetType="item"
          targetId={item.id}
          label="確定項目を削除"
          onDeleted={onDeleted}
        />
      </section>
    </>
  );
}
