import { View } from "react-native";
import type { Action } from "../../../../packages/domain/actions";
import type { DemoIssue } from "../demo/types";
import { emptyAction, localDateTime } from "../format";
import { Check, Choices, Copy, Field, ui } from "./ui";

export function ActionEditor({
  value,
  onChange,
  issues = [],
  disabled,
  testIDPrefix = "action",
}: {
  value: Action;
  onChange: (value: Action) => void;
  issues?: DemoIssue[];
  disabled?: boolean;
  testIDPrefix?: string;
}) {
  const set = (key: string, next: unknown) => {
    const changed = { ...value, [key]: next };
    if (
      value.type === "material" &&
      (key === "required_on" || key === "prepare_on")
    )
      changed.due_date = changed.prepare_on ?? changed.required_on;
    onChange(changed);
  };
  const date = (label: string, key: string, hint?: string) => (
    <Field
      label={label}
      value={value[key] ?? ""}
      editable={!disabled}
      autoCapitalize="none"
      autoCorrect={false}
      placeholder="2027-04-13"
      maxLength={10}
      onChangeText={(text) => set(key, text || null)}
      hint={hint ?? "年-月-日（例：2027-04-13）"}
    />
  );
  const flags = issues.map((issue) => issue.code.toUpperCase());
  const requiredAcks: { key: string; label: string; needed: boolean }[] = [
    {
      key: "date_unknown",
      label: "日付が未定で、ICSに出力できないことを確認しました。",
      needed: value.date_mode === "unknown",
    },
    {
      key: "scope_unassigned",
      label: "誰の項目か未定のまま、デモ一覧へ保存します。",
      needed: value.scope === "unassigned",
    },
    {
      key: "conditional_item",
      label: "条件・繰返し・予備日などの原文を確認しました。",
      needed:
        !!value.condition_text ||
        flags.some((code) => /CONDITIONAL|REPEATING/.test(code)),
    },
    {
      key: "amount_unknown",
      label:
        "金額と単位を原文で確認・訂正しました。不明な部分は不明のまま保存します。",
      needed:
        value.type === "payment" &&
        (value.amount_jpy === null ||
          value.amount_basis === "unknown" ||
          flags.includes("AMOUNT_UNIT_UNKNOWN") ||
          flags.includes("AMOUNT_UNKNOWN")),
    },
    {
      key: "inferred_date",
      label:
        "日付・年を原文と照合しました。不明・矛盾する値は訂正するか日付未定にしました。",
      needed:
        flags.some((code) =>
          /YEAR_INFERRED|WEEKDAY_MISMATCH|RELATIVE|DATE_ORDER|INVALID_DATE|DATE_UNKNOWN/.test(
            code,
          ),
        ) && value.date_mode !== "unknown",
    },
    {
      key: "end_missing",
      label: "予定の終了が未定で、ICS共有前に別途確認することを理解しました。",
      needed:
        flags.includes("END_MISSING") &&
        value.type === "event" &&
        value.date_mode !== "unknown" &&
        !(value.date_mode === "date" ? value.end_date : value.end_at),
    },
    {
      key: "evidence_unverified",
      label: "根拠が一致しない箇所を同梱原本で確認しました。",
      needed: flags.some((code) => /EVIDENCE/.test(code)),
    },
    {
      key: "prepare_after_required",
      label: "準備日と必要日の前後関係を確認・訂正しました。",
      needed:
        value.type === "material" &&
        ((!!value.prepare_on &&
          !!value.required_on &&
          value.prepare_on > value.required_on) ||
          flags.includes("PREPARE_AFTER_REQUIRED")),
    },
  ];
  return (
    <View>
      <Field
        testID={`${testIDPrefix}-title-input`}
        label="タイトル（必須）"
        value={value.title ?? ""}
        editable={!disabled}
        maxLength={120}
        onChangeText={(text) => set("title", text)}
      />
      <Choices
        label="種類"
        value={value.type}
        disabled={disabled}
        options={[
          { value: "task", label: "提出・対応" },
          { value: "event", label: "予定" },
          { value: "material", label: "持ち物" },
          { value: "payment", label: "支払" },
        ]}
        onChange={(type) =>
          onChange({
            ...emptyAction(type),
            title: value.title,
            description: value.description,
            condition_text: value.condition_text,
            date_expression: value.date_expression,
          })
        }
      />
      <Choices
        label="対象"
        value={value.scope}
        disabled={disabled}
        options={[
          { value: "household", label: "家庭全体" },
          { value: "unassigned", label: "対象未定" },
        ]}
        onChange={(scope) => set("scope", scope)}
      />
      <Choices
        label="日付の扱い"
        value={value.date_mode}
        disabled={disabled}
        options={[
          { value: "unknown", label: "日付未定" },
          { value: "date", label: "日付のみ" },
          { value: "datetime", label: "日付と時刻" },
        ]}
        onChange={(mode) =>
          onChange({
            ...value,
            date_mode: mode,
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
            },
          })
        }
      />
      {value.date_mode !== "unknown" && (
        <>
          {value.type === "event" ? (
            value.date_mode === "date" ? (
              <>
                {date("開始日（必須）", "start_date")}
                {date("終了日（任意）", "end_date")}
              </>
            ) : (
              <>
                <Field
                  label="開始日時（必須・日本時間）"
                  value={localDateTime(value.start_at)}
                  editable={!disabled}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="2027-04-13 09:00"
                  onChangeText={(text) => set("start_at", text || null)}
                  hint="年-月-日 時:分。元資料にない時刻を推測しないでください。"
                />
                <Field
                  label="終了日時（任意・日本時間）"
                  value={localDateTime(value.end_at)}
                  editable={!disabled}
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="2027-04-13 10:00"
                  onChangeText={(text) => set("end_at", text || null)}
                  hint="終了不明のまま保存できます。ICSでは別途確認します。"
                />
              </>
            )
          ) : value.type === "material" ? (
            <>
              {date("必要日", "required_on")}
              {date(
                "準備日",
                "prepare_on",
                "必要日と準備日を分けて入力できます。どちらか一方は必須です。",
              )}
            </>
          ) : (
            date("期限日（必須）", "due_date")
          )}
          {value.type !== "event" && value.date_mode === "datetime" && (
            <Field
              label="期限時刻（日本時間）"
              value={value.due_time ?? ""}
              editable={!disabled}
              autoCorrect={false}
              placeholder="14:30"
              maxLength={5}
              onChangeText={(text) => set("due_time", text || null)}
              hint="「登校時」など曖昧な表現は条件欄へ残してください。"
            />
          )}
        </>
      )}
      {value.type === "payment" && (
        <>
          <Field
            label="金額（円・未記載なら空欄）"
            value={value.amount_jpy === null ? "" : String(value.amount_jpy)}
            editable={!disabled}
            keyboardType="number-pad"
            maxLength={8}
            onChangeText={(text) => {
              if (/^\d*$/.test(text))
                set("amount_jpy", text ? Number(text) : null);
            }}
          />
          <Choices
            label="金額の単位"
            value={value.amount_basis}
            disabled={disabled}
            options={[
              { value: "per_child", label: "1人分" },
              { value: "household_total", label: "家庭合計" },
              { value: "unknown", label: "単位不明" },
            ]}
            onChange={(basis) => set("amount_basis", basis)}
          />
          <Field
            label="支払方法のメモ"
            value={value.payment_method_note ?? ""}
            editable={!disabled}
            maxLength={300}
            onChangeText={(text) => set("payment_method_note", text)}
            hint="口座番号や実際の金融情報は入力しないでください。"
          />
        </>
      )}
      <Field
        label="説明"
        value={value.description ?? ""}
        editable={!disabled}
        multiline
        maxLength={2000}
        onChangeText={(text) => set("description", text)}
      />
      <Field
        label="条件・原文の注意"
        value={value.condition_text ?? ""}
        editable={!disabled}
        multiline
        maxLength={1000}
        onChangeText={(text) => set("condition_text", text)}
      />
      {!!value.date_expression && (
        <Copy style={ui.note}>元の日付表現：{value.date_expression}</Copy>
      )}
      {requiredAcks.some((ack) => ack.needed) && (
        <View style={ui.warning}>
          <Copy style={ui.fieldLabel}>確認してから保存してください</Copy>
          {requiredAcks
            .filter((ack) => ack.needed)
            .map((ack) => (
              <Check
                testID={`${testIDPrefix}-ack-${ack.key}`}
                key={ack.key}
                label={ack.label}
                checked={value.acknowledgements?.[ack.key] === true}
                disabled={disabled}
                onChange={(checked) =>
                  set("acknowledgements", {
                    ...value.acknowledgements,
                    [ack.key]: checked,
                  })
                }
              />
            ))}
        </View>
      )}
    </View>
  );
}
