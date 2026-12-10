import { useEffect, useState } from "react";
import { View } from "react-native";
import type { Action } from "../../../../packages/domain/actions";
import {
  calendarPreview,
  type CalendarOptions,
} from "../../../../packages/domain/calendar";
import type { DemoItem } from "../demo/types";
import {
  actionDate,
  actionLabels,
  dateLabel,
  emptyAction,
  localDateTime,
  normalizeAction,
  timeLabel,
} from "../format";
import { ActionEditor } from "./action-editor";
import { Button, Check, Choices, Copy, Field, Heading, Panel, ui } from "./ui";

export function ManualScreen({
  busy,
  onDirty,
  onSave,
}: {
  busy: boolean;
  onDirty: (dirty: boolean) => void;
  onSave: (value: Action) => Promise<boolean>;
}) {
  const [value, setValue] = useState(emptyAction);
  const dirty = JSON.stringify(value) !== JSON.stringify(emptyAction());
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  return (
    <>
      <Heading>テスト用に手入力</Heading>
      <Copy style={ui.muted}>
        架空の内容だけを入力してください。この端末のデモ一覧へ保存します。
      </Copy>
      <Panel>
        <ActionEditor
          testIDPrefix="manual"
          value={value}
          onChange={setValue}
          disabled={busy}
        />
        <Button
          testID="manual-save"
          disabled={busy}
          onPress={() => {
            void onSave(normalizeAction(value));
          }}
        >
          内容を確認して保存
        </Button>
      </Panel>
    </>
  );
}

export function ItemScreen({
  item,
  busy,
  onDelete,
  onDocument,
  onExport,
}: {
  item: DemoItem;
  busy: boolean;
  onDelete: () => void;
  onDocument: (id: string) => void;
  onExport: (options: CalendarOptions) => Promise<boolean>;
}) {
  const value = item.value;
  const calendar = calendarPreview({
    ...value,
    id: item.id,
    version: item.version,
  });
  const [showCalendar, setShowCalendar] = useState(false);
  const [presentation, setPresentation] = useState<"original" | "all_day">(
    calendar.all_day ? "all_day" : "original",
  );
  const [title, setTitle] = useState(value.title as string);
  const [notes, setNotes] = useState("");
  const [endDate, setEndDate] = useState((value.end_date ?? "") as string);
  const [endAt, setEndAt] = useState(localDateTime(value.end_at));
  const [accepted, setAccepted] = useState(false);
  const allDayStart =
    value.type === "event"
      ? (value.start_date ??
        (value.start_at
          ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Tokyo" }).format(
              new Date(value.start_at),
            )
          : null))
      : value.due_date;
  return (
    <>
      <Copy style={ui.badge}>{actionLabels[value.type]} · 確定済みデモ</Copy>
      <Heading testID="item-title">{value.title}</Heading>
      <Panel>
        <Copy
          style={{
            fontSize: 19,
            lineHeight: 29,
            color: "#205F54",
            marginBottom: 18,
          }}
        >
          {actionDate(value)}
        </Copy>
        <Copy>
          対象：{value.scope === "household" ? "家庭全体" : "対象未定"}
        </Copy>
        <Copy>
          状態：
          {{
            open: "未着手",
            in_progress: "対応中",
            done: "完了",
            cancelled: "取消",
          }[value.status as string] ?? value.status}
        </Copy>
        {value.type === "material" && (
          <>
            <Copy>必要日：{dateLabel(value.required_on)}</Copy>
            <Copy>準備日：{dateLabel(value.prepare_on)}</Copy>
          </>
        )}
        {value.type === "payment" && (
          <>
            <Copy>
              金額：
              {value.amount_jpy === null
                ? "不明"
                : `${Number(value.amount_jpy).toLocaleString("ja-JP")}円`}{" "}
              ·{" "}
              {{
                per_child: "1人分",
                household_total: "家庭合計",
                unknown: "単位不明",
              }[value.amount_basis as string] ?? ""}
            </Copy>
            <Copy>{value.payment_method_note}</Copy>
            <Copy style={ui.note}>支払の記録用です。送金は行いません。</Copy>
          </>
        )}
        {!!value.description && (
          <>
            <View style={ui.divider} />
            <Heading level={3}>説明</Heading>
            <Copy selectable>{value.description}</Copy>
          </>
        )}
        {!!value.condition_text && (
          <>
            <Heading level={3}>条件・注意</Heading>
            <Copy selectable>{value.condition_text}</Copy>
          </>
        )}
        <Copy style={ui.note}>保存日時：{timeLabel(item.createdAt)}</Copy>
        {!!item.evidence.length && (
          <>
            <View style={ui.divider} />
            <Heading level={2}>原文の根拠</Heading>
            {item.evidence.map((evidence, index) => (
              <View style={ui.quote} key={index}>
                <Copy selectable>{evidence.excerpt}</Copy>
                <Copy style={ui.note}>元資料 {evidence.page_number}ページ</Copy>
              </View>
            ))}
          </>
        )}
        {item.originalState === "deleted" && (
          <Copy style={ui.note}>
            原本参照は削除済みです。確定内容と最小限の根拠は残しています。
          </Copy>
        )}
        {item.sourceDocumentId && item.originalState === "available" && (
          <Button
            tone="secondary"
            onPress={() => onDocument(item.sourceDocumentId!)}
          >
            元のデモ資料を確認
          </Button>
        )}
      </Panel>
      <Panel>
        <Heading level={2}>カレンダーへ渡す</Heading>
        <Copy>
          ICSは出力時点のコピーです。変更・削除は外部カレンダーに自動同期されません。
        </Copy>
        {!calendar.eligible ? (
          <Copy style={ui.warning}>{calendar.reason}</Copy>
        ) : !showCalendar ? (
          <Button
            testID="item-share-preview"
            onPress={() => setShowCalendar(true)}
          >
            ICSの内容を確認
          </Button>
        ) : (
          <>
            <Field
              label="出力タイトル"
              value={title}
              maxLength={120}
              editable={!busy}
              onChangeText={setTitle}
            />
            <Field
              label="出力するメモ（任意）"
              value={notes}
              maxLength={1000}
              multiline
              editable={!busy}
              onChangeText={setNotes}
              hint="原本画像や根拠はICSへ自動で含めません。"
            />
            <Choices
              label="カレンダーでの日付の扱い"
              value={presentation}
              disabled={busy || calendar.all_day}
              options={
                calendar.all_day
                  ? [{ value: "all_day", label: "終日として渡す" }]
                  : [
                      { value: "original", label: "時刻を指定する" },
                      { value: "all_day", label: "終日として渡す" },
                    ]
              }
              onChange={setPresentation}
            />
            {presentation === "all_day" ? (
              <>
                <Copy>開始：{dateLabel(allDayStart)} · 終日</Copy>
                <Field
                  label="終了日（含む・任意）"
                  value={endDate}
                  onChangeText={setEndDate}
                  editable={!busy}
                  autoCorrect={false}
                  autoCapitalize="none"
                  placeholder="2027-04-13"
                  maxLength={10}
                  hint="空欄は元の終了日、未設定なら開始日と同日です。ICS内の終了日は翌日になります。"
                />
              </>
            ) : (
              <>
                <Copy>開始：{timeLabel(calendar.start_at)}</Copy>
                <Field
                  label="終了日時（日本時間・必須）"
                  value={endAt}
                  onChangeText={setEndAt}
                  editable={!busy}
                  autoCorrect={false}
                  autoCapitalize="none"
                  placeholder="2027-04-13 10:00"
                  hint="確認して補った終了日時です。元資料の値と区別します。"
                />
              </>
            )}
            <Check
              testID="item-share-ack"
              label="タイトル・日時・共有先と、再取込で重複する可能性を確認しました。保存結果は共有先のカレンダーで確認します。"
              checked={accepted}
              onChange={setAccepted}
              disabled={busy}
            />
            <Button
              testID="item-share"
              disabled={busy || !accepted || !title.trim()}
              onPress={() => {
                const normalizedEnd = endAt
                  ? (normalizeAction({ start_at: endAt }).start_at as string)
                  : null;
                void onExport({
                  presentation,
                  title: title.trim(),
                  notes,
                  confirmed_end_date: endDate || null,
                  confirmed_end_at: normalizedEnd,
                }).then((done) => {
                  if (done) setAccepted(false);
                });
              }}
            >
              ICSを生成して共有
            </Button>
          </>
        )}
      </Panel>
      <Panel>
        <Heading level={2}>このデモ項目を削除</Heading>
        <Copy>
          この端末の項目だけが対象です。すでに共有したカレンダーのコピーは、共有先で削除してください。
        </Copy>
        <Button
          testID="item-delete"
          tone="text"
          disabled={busy}
          onPress={onDelete}
        >
          この確定項目を削除
        </Button>
      </Panel>
    </>
  );
}
