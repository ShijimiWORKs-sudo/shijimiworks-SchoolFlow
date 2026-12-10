import { useEffect, useState } from "react";
import { View } from "react-native";
import type { Action } from "../../../../packages/domain/actions";
import type { DemoCandidate, DemoDocument, DemoSelection } from "../demo/types";
import { actionDate, actionLabels, normalizeAction } from "../format";
import { getMobileSample } from "../samples";
import { ActionEditor } from "./action-editor";
import { SamplePages } from "./sample-pages";
import { Button, Check, Choices, Copy, Heading, Panel, ui } from "./ui";

type Draft = { value: Action; selected: boolean; dirty: boolean };
export function DocumentScreen({
  document,
  busy,
  onDirty,
  onSave,
  onConfirm,
  onDelete,
  onManual,
  onShareOriginal,
}: {
  document: DemoDocument;
  busy: boolean;
  onDirty: (dirty: boolean) => void;
  onSave: (candidate: DemoCandidate, value: Action) => Promise<boolean>;
  onConfirm: (selections: DemoSelection[]) => Promise<boolean>;
  onDelete: (mode: "original" | "with_items") => void;
  onManual: () => void;
  onShareOriginal: () => void;
}) {
  const [view, setView] = useState<"candidates" | "original">("candidates");
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() =>
    Object.fromEntries(
      document.candidates.map((candidate) => [
        candidate.id,
        {
          value: candidate.edited ?? candidate.original,
          selected: false,
          dirty: false,
        },
      ]),
    ),
  );
  const [accepted, setAccepted] = useState(false);
  const [showOriginalValue, setShowOriginalValue] = useState<
    Record<string, boolean>
  >({});
  const sample = getMobileSample(document.sampleId);
  const dirty = Object.values(drafts).some((draft) => draft.dirty);
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  const selected = document.candidates.filter(
    (candidate) => drafts[candidate.id]?.selected && !candidate.confirmedItemId,
  );
  return (
    <>
      <Heading>{document.title}</Heading>
      <Copy style={ui.muted}>
        {document.format} · 元資料{document.pages.length}ページ ·
        この端末だけに保存
      </Copy>
      <Copy style={ui.note}>
        候補は同梱fixtureの確認用データです。実AIによる解析結果ではありません。
      </Copy>
      {document.originalState === "available" && sample ? (
        <>
          <Choices
            label="確認する内容"
            value={view}
            options={[
              {
                value: "candidates",
                label: `候補 ${document.candidates.length}件`,
              },
              { value: "original", label: "同梱原文" },
            ]}
            onChange={setView}
          />
          {view === "original" ? (
            <>
              <Button
                tone="secondary"
                onPress={onShareOriginal}
                disabled={busy}
              >
                同梱{document.format}を共有・別アプリで開く
              </Button>
              <Copy style={ui.note}>
                共有先は次のOS画面で自分で選択します。任意の資料は読み込みません。
              </Copy>
              <SamplePages
                sample={sample}
                pageNumbers={document.pages.map((page) => page.pageNumber)}
              />
            </>
          ) : (
            <>
              {document.candidates.length === 0 && (
                <Panel>
                  <Heading level={2}>確認用の行動候補は0件です</Heading>
                  <Copy>
                    対応が不要という意味ではありません。同梱原文を確認し、必要ならテスト用の手入力をお試しください。
                  </Copy>
                  <Button onPress={onManual} tone="secondary">
                    テスト用に手入力する
                  </Button>
                </Panel>
              )}
              {document.candidates.map((candidate, index) => {
                const draft = drafts[candidate.id];
                if (!draft) return null;
                return (
                  <Panel key={candidate.id}>
                    <Copy style={ui.badge}>
                      {actionLabels[draft.value.type]} · 候補{index + 1}
                    </Copy>
                    <Heading level={2}>
                      {candidate.confirmedItemId
                        ? (candidate.edited ?? candidate.original).title
                        : draft.value.title}
                    </Heading>
                    <Copy>{actionDate(draft.value)}</Copy>
                    <Check
                      testID={`candidate-select-${index + 1}`}
                      label={
                        candidate.confirmedItemId
                          ? "この候補は確定済みです"
                          : `候補${index + 1}を新規登録する`
                      }
                      checked={!!candidate.confirmedItemId || draft.selected}
                      disabled={busy || !!candidate.confirmedItemId}
                      onChange={(selected) =>
                        setDrafts((current) => ({
                          ...current,
                          [candidate.id]: { ...draft, selected },
                        }))
                      }
                    />
                    {candidate.issues.length > 0 && (
                      <View style={ui.warning}>
                        <Heading level={3}>
                          確認課題 {candidate.issues.length}件
                        </Heading>
                        {candidate.issues.map((issue, issueIndex) => (
                          <Copy
                            key={`${issue.code}-${issueIndex}`}
                            style={{ marginBottom: 7 }}
                          >
                            ・{issue.message}
                          </Copy>
                        ))}
                      </View>
                    )}
                    <Heading level={3}>原文の根拠</Heading>
                    {candidate.evidence.map((evidence, index) => (
                      <View key={index} style={ui.quote}>
                        <Copy selectable>{evidence.excerpt}</Copy>
                        <Copy style={ui.note}>
                          元資料 {evidence.page_number}ページ
                        </Copy>
                        <Button
                          tone="text"
                          disabled={busy}
                          onPress={() => setView("original")}
                        >
                          該当する同梱原文を確認
                        </Button>
                      </View>
                    ))}
                    {candidate.evidence.length === 0 && (
                      <Copy style={ui.muted}>
                        対応する根拠がありません。同梱原文を確認してください。
                      </Copy>
                    )}
                    {!candidate.confirmedItemId && draft.selected && (
                      <>
                        <View style={ui.divider} />
                        <Heading level={3}>内容を確認・訂正</Heading>
                        <ActionEditor
                          testIDPrefix="candidate"
                          value={draft.value}
                          issues={candidate.issues}
                          disabled={busy}
                          onChange={(value) =>
                            setDrafts((current) => ({
                              ...current,
                              [candidate.id]: { ...draft, value, dirty: true },
                            }))
                          }
                        />
                        {draft.dirty && (
                          <Copy style={ui.note}>未保存の編集があります。</Copy>
                        )}
                        <Button
                          testID="candidate-save-draft"
                          tone="secondary"
                          disabled={busy || !draft.dirty}
                          onPress={() => {
                            void onSave(
                              candidate,
                              normalizeAction(draft.value),
                            ).then((saved) => {
                              if (saved)
                                setDrafts((current) => ({
                                  ...current,
                                  [candidate.id]: {
                                    ...draft,
                                    value: normalizeAction(draft.value),
                                    dirty: false,
                                  },
                                }));
                            });
                          }}
                        >
                          下書きを端末に保存
                        </Button>
                      </>
                    )}
                    <Button
                      tone="text"
                      onPress={() =>
                        setShowOriginalValue((current) => ({
                          ...current,
                          [candidate.id]: !current[candidate.id],
                        }))
                      }
                    >
                      {showOriginalValue[candidate.id]
                        ? "元の確認用データを閉じる"
                        : "元の確認用データを見る"}
                    </Button>
                    {showOriginalValue[candidate.id] && (
                      <View style={ui.quote}>
                        <Copy>{candidate.original.title}</Copy>
                        <Copy>{actionDate(candidate.original)}</Copy>
                        <Copy>{candidate.original.date_expression}</Copy>
                      </View>
                    )}
                  </Panel>
                );
              })}
              <Panel>
                <Heading level={2}>選択した内容を確定</Heading>
                <Copy>
                  新規登録 {selected.length}
                  件。選ばなかった候補は確定一覧へ入りません。
                </Copy>
                <Check
                  testID="candidate-confirm-ack"
                  checked={accepted}
                  disabled={busy}
                  onChange={setAccepted}
                  label="原文と訂正内容を確認し、選択した項目をこの端末のデモ一覧へ保存します。クラウドや他の端末とは共有しません。"
                />
                <Button
                  testID="candidate-confirm"
                  disabled={busy || !accepted || selected.length === 0}
                  onPress={() => {
                    void onConfirm(
                      selected.map((candidate) => ({
                        candidateId: candidate.id,
                        version: candidate.version,
                        value: normalizeAction(drafts[candidate.id]!.value),
                      })),
                    ).then((saved) => {
                      if (saved) {
                        setAccepted(false);
                        setDrafts((current) =>
                          Object.fromEntries(
                            Object.entries(current).map(([key, draft]) => [
                              key,
                              selected.some((candidate) => candidate.id === key)
                                ? { ...draft, dirty: false, selected: false }
                                : draft,
                            ]),
                          ),
                        );
                      }
                    });
                  }}
                >
                  {selected.length}件を確認して確定
                </Button>
              </Panel>
            </>
          )}
        </>
      ) : (
        <Panel>
          <Heading level={2}>
            {document.originalState === "deleted"
              ? "このデモ資料の原本参照は削除済みです"
              : "対応する同梱サンプルを表示できません"}
          </Heading>
          <Copy>
            {document.originalState === "deleted"
              ? "確定項目と保存済みの最小根拠は残ります。同梱サンプル自体はアプリに含まれるため、サンプル一覧から新しく体験できます。"
              : "保存データは自動削除していません。現在のサンプル一覧から選び直すか、アプリの版を確認してください。"}
          </Copy>
        </Panel>
      )}
      <Panel>
        <Heading level={2}>この端末のデモ資料を削除</Heading>
        <Copy>
          原本参照だけを消す操作と、関連する確定項目も消す操作を選べます。
        </Copy>
        {document.originalState === "available" && (
          <Button
            testID="document-delete-original"
            tone="secondary"
            disabled={busy}
            onPress={() => onDelete("original")}
          >
            原本参照・未確定候補だけを削除
          </Button>
        )}
        <Button
          testID="document-delete-with-items"
          tone="text"
          disabled={busy}
          onPress={() => onDelete("with_items")}
        >
          資料と関連する確定項目を削除
        </Button>
      </Panel>
    </>
  );
}
