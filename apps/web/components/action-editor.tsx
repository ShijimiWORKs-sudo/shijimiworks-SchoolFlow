"use client";

import { useId } from "react";
import { fromLocalInput, toLocalInput } from "../lib/dates";
import { typeLabels, type ActionValue, type Candidate } from "../lib/types";

export function ActionEditor({
  value,
  onChange,
  issues = [],
  disabled = false,
}: {
  value: ActionValue;
  onChange: (value: ActionValue) => void;
  issues?: Candidate["issues"];
  disabled?: boolean;
}) {
  const prefix = useId();
  const set = <K extends keyof ActionValue>(key: K, next: ActionValue[K]) =>
    onChange({ ...value, [key]: next });
  const ack = (key: string, checked: boolean) =>
    set("acknowledgements", { ...value.acknowledgements, [key]: checked });
  const acknowledgements: [string, string][] = [];
  if (value.date_mode === "unknown")
    acknowledgements.push([
      "date_unknown",
      "日付未定として保存します。日付のある予定には表示されません。",
    ]);
  if (value.scope === "unassigned")
    acknowledgements.push([
      "scope_unassigned",
      "対象が未定であることを確認しました。",
    ]);
  if (
    value.type === "event" &&
    value.date_mode !== "unknown" &&
    !(value.date_mode === "date" ? value.end_date : value.end_at)
  )
    acknowledgements.push([
      "end_missing",
      "終了が未設定であることを確認しました。出力時に確認します。",
    ]);
  if (
    value.type === "payment" &&
    (value.amount_jpy === null ||
      value.amount_basis === "unknown" ||
      issues.some((issue) => issue.code === "AMOUNT_UNIT_UNKNOWN"))
  )
    acknowledgements.push([
      "amount_unknown",
      "金額または金額の単位が不明であることを確認しました。",
    ]);
  if (
    value.condition_text ||
    issues.some((issue) =>
      ["CONDITIONAL", "REPEATING_UNSUPPORTED"].includes(issue.code),
    )
  )
    acknowledgements.push([
      "conditional_item",
      "条件付きの内容を原文で確認しました。",
    ]);
  if (
    value.prepare_on &&
    value.required_on &&
    value.prepare_on > value.required_on
  )
    acknowledgements.push([
      "prepare_after_required",
      "準備日が必要日より後であることを確認しました。",
    ]);
  if (
    issues.some((issue) =>
      [
        "YEAR_INFERRED",
        "WEEKDAY_MISMATCH",
        "RELATIVE_BASE_MISSING",
        "RELATIVE_DATE",
        "DATE_ORDER_INVALID",
      ].includes(issue.code),
    )
  )
    acknowledgements.push([
      "inferred_date",
      "推定された日付・曜日・基準日を原文と照合しました。",
    ]);
  if (issues.some((issue) => issue.code === "EVIDENCE_UNVERIFIED"))
    acknowledgements.push([
      "evidence_unverified",
      "位置や一致を確認できない根拠を、原本で確認しました。",
    ]);

  function changeType(type: ActionValue["type"]) {
    if (type === value.type) return;
    if (
      !window.confirm(
        "種別を変更すると、この種別で使わない日付・金額・持ち物の欄をクリアします。変更しますか？",
      )
    )
      return;
    onChange({
      ...value,
      type,
      due_date: null,
      due_time: null,
      start_date: null,
      end_date: null,
      start_at: null,
      end_at: null,
      required_on: null,
      prepare_on: null,
      amount_jpy: null,
      amount_basis: type === "payment" ? "unknown" : "not_applicable",
      payment_method_note: "",
      checklist: [],
      acknowledgements: {},
    });
  }
  function changeDateMode(date_mode: ActionValue["date_mode"]) {
    onChange({
      ...value,
      date_mode,
      due_date: null,
      due_time: null,
      start_date: null,
      end_date: null,
      start_at: null,
      end_at: null,
      required_on: null,
      prepare_on: null,
      acknowledgements: {
        ...value.acknowledgements,
        date_unknown: false,
        end_missing: false,
      },
    });
  }
  const dateField = (
    field:
      | "due_date"
      | "start_date"
      | "end_date"
      | "required_on"
      | "prepare_on",
    label: string,
    required = false,
  ) => (
    <label className="field" htmlFor={`${prefix}-${field}`}>
      <span>
        {label}
        {required && <small>必須</small>}
      </span>
      <input
        id={`${prefix}-${field}`}
        type="date"
        value={value[field] ?? ""}
        required={required}
        onChange={(event) => {
          const next = event.target.value || null;
          if (field === "required_on" || field === "prepare_on") {
            const changed = { ...value, [field]: next };
            onChange({
              ...changed,
              due_date: changed.prepare_on ?? changed.required_on,
            });
          } else set(field, next);
        }}
      />
    </label>
  );

  return (
    <fieldset disabled={disabled} className="editor-fields">
      <div className="form-grid">
        <label className="field">
          <span>
            種別 <small>必須</small>
          </span>
          <select
            value={value.type}
            onChange={(event) =>
              changeType(event.target.value as ActionValue["type"])
            }
          >
            {Object.entries(typeLabels).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>
            対象 <small>必須</small>
          </span>
          <select
            value={value.scope}
            onChange={(event) =>
              set("scope", event.target.value as ActionValue["scope"])
            }
          >
            <option value="household">家庭全体</option>
            <option value="unassigned">対象未定</option>
          </select>
        </label>
      </div>
      <label className="field">
        <span>
          タイトル <small>必須</small>
        </span>
        <input
          value={value.title}
          maxLength={120}
          required
          onChange={(event) => set("title", event.target.value)}
          placeholder="例：保護者面談の希望日を提出"
        />
      </label>
      <label className="field">
        <span>
          日付の扱い <small>必須</small>
        </span>
        <select
          value={value.date_mode}
          onChange={(event) =>
            changeDateMode(event.target.value as ActionValue["date_mode"])
          }
        >
          <option value="date">日付のみ（時刻未設定）</option>
          <option value="datetime">日時を指定</option>
          <option value="unknown">日付未定</option>
        </select>
      </label>
      {value.date_mode !== "unknown" && (
        <div className="form-grid">
          {value.type === "event" ? (
            value.date_mode === "date" ? (
              <>
                {dateField("start_date", "開始日", true)}
                {dateField("end_date", "終了日")}
              </>
            ) : (
              <>
                <label className="field">
                  <span>
                    開始日時 <small>必須</small>
                  </span>
                  <input
                    type="datetime-local"
                    value={toLocalInput(value.start_at)}
                    required
                    onChange={(event) =>
                      set("start_at", fromLocalInput(event.target.value))
                    }
                  />
                </label>
                <label className="field">
                  <span>終了日時</span>
                  <input
                    type="datetime-local"
                    value={toLocalInput(value.end_at)}
                    onChange={(event) =>
                      set("end_at", fromLocalInput(event.target.value))
                    }
                  />
                </label>
              </>
            )
          ) : value.type === "material" ? (
            <>
              {dateField("required_on", "必要日")}
              {dateField("prepare_on", "準備日")}
            </>
          ) : (
            dateField("due_date", "期限日", true)
          )}
          {value.type !== "event" && value.date_mode === "datetime" && (
            <label className="field">
              <span>
                期限時刻 <small>必須</small>
              </span>
              <input
                type="time"
                value={value.due_time ?? ""}
                required
                onChange={(event) =>
                  set("due_time", event.target.value || null)
                }
              />
            </label>
          )}
        </div>
      )}
      <p className="field-note">
        時刻のある情報は日本時間（Asia/Tokyo）です。原文にない時刻や終了を補いません。
      </p>
      {value.type === "payment" && (
        <div className="form-grid">
          <label className="field">
            <span>金額（円）</span>
            <input
              type="number"
              min="0"
              max="99999999"
              step="1"
              value={value.amount_jpy ?? ""}
              placeholder="不明の場合は空欄"
              onChange={(event) =>
                set(
                  "amount_jpy",
                  event.target.value === "" ? null : Number(event.target.value),
                )
              }
            />
          </label>
          <label className="field">
            <span>金額の単位</span>
            <select
              value={value.amount_basis}
              onChange={(event) =>
                set(
                  "amount_basis",
                  event.target.value as ActionValue["amount_basis"],
                )
              }
            >
              <option value="unknown">不明</option>
              <option value="household_total">家庭の合計</option>
              <option value="per_child">1人分</option>
            </select>
          </label>
        </div>
      )}
      <label className="field">
        <span>条件メモ</span>
        <input
          value={value.condition_text}
          maxLength={500}
          placeholder="例：雨天時は翌日に延期"
          onChange={(event) => set("condition_text", event.target.value)}
        />
      </label>
      <details className="more-fields">
        <summary>説明・日付の原文を編集</summary>
        <label className="field">
          <span>説明</span>
          <textarea
            value={value.description}
            maxLength={2000}
            rows={3}
            onChange={(event) => set("description", event.target.value)}
          />
        </label>
        <label className="field">
          <span>日付の原文</span>
          <textarea
            value={value.date_expression}
            maxLength={500}
            rows={2}
            onChange={(event) => set("date_expression", event.target.value)}
          />
        </label>
      </details>
      {!!acknowledgements.length && (
        <div className="acknowledgements">
          <p className="eyebrow">確認事項</p>
          {acknowledgements.map(([key, label]) => (
            <label className="check-row" key={key}>
              <input
                type="checkbox"
                checked={value.acknowledgements?.[key] === true}
                onChange={(event) => ack(key, event.target.checked)}
              />
              <span>{label}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
