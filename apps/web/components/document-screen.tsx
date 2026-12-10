"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, asList, errorMessage } from "../lib/api";
import { actionDate, timeLabel } from "../lib/dates";
import {
  stateLabels,
  typeLabels,
  type ActionValue,
  type Candidate,
  type DocumentRecord,
  type Job,
  type PublicConfig,
} from "../lib/types";
import { ActionEditor } from "./action-editor";
import { DeletionControl } from "./deletion-control";
import { Icon } from "./icons";
import { Feedback, Loading, PageHeading, useOperation } from "./shared";

type Draft = {
  value: ActionValue;
  selected: boolean;
  key: string;
  dirty: boolean;
};
export function DocumentScreen({
  id,
  config,
  analyticsAccepted,
  onBack,
  onConfirmed,
  onManual,
}: {
  id: string;
  config: PublicConfig;
  analyticsAccepted: boolean;
  onBack: () => void;
  onConfirmed: () => Promise<void>;
  onManual: () => void;
}) {
  const operation = useOperation();
  const [document, setDocument] = useState<DocumentRecord | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [originals, setOriginals] = useState<
    { page_number: number; url: string; expires_at: string }[]
  >([]);
  const [view, setView] = useState<"candidates" | "original">("candidates");
  const [shared, setShared] = useState(false);
  const [reanalysisAccepted, setReanalysisAccepted] = useState(false);
  const [additionalUsageAccepted, setAdditionalUsageAccepted] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [pollError, setPollError] = useState("");
  const currentGeneration = useRef(-1);
  const dirty = Object.values(drafts).some((draft) => draft.dirty);
  useEffect(() => {
    window.dispatchEvent(
      new CustomEvent("schoolflow-draft-change", { detail: dirty }),
    );
    return () => {
      window.dispatchEvent(
        new CustomEvent("schoolflow-draft-change", { detail: false }),
      );
    };
  }, [dirty]);
  const selected = candidates.filter(
    (candidate) =>
      drafts[candidate.id]?.selected && !candidate.created_item_ids?.length,
  );
  useEffect(() => {
    if (!dirty) return;
    const listener = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", listener);
    return () => window.removeEventListener("beforeunload", listener);
  }, [dirty]);

  const load = useCallback(async () => {
    const next = await api<DocumentRecord>(`/v1/documents/${id}`);
    setDocument(next);
    if (next.original_state !== "available") {
      setOriginals([]);
      setCandidates([]);
      setDrafts({});
      setView("candidates");
    }
    const nextJob = next.current_job_id
      ? await api<Job>(`/v1/jobs/${next.current_job_id}`)
      : null;
    setJob(nextJob);
    if (
      next.original_state === "available" &&
      ["review_required", "confirmed"].includes(next.state) &&
      currentGeneration.current !== next.current_generation
    ) {
      const entries = asList(
        await api<Candidate[]>(`/v1/documents/${id}/candidates`),
      );
      setCandidates(entries);
      setDrafts(
        Object.fromEntries(
          entries.map((candidate) => [
            candidate.id,
            {
              value: candidate.edited ?? candidate.suggested,
              selected: false,
              key:
                candidate.draft_variants?.[0]?.client_item_key ?? candidate.id,
              dirty: false,
            },
          ]),
        ),
      );
      currentGeneration.current = next.current_generation;
    }
    setLoaded(true);
    setPollError("");
    return next;
  }, [id]);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let delay = 2000;
    async function poll() {
      if (stopped || globalThis.document.visibilityState === "hidden") return;
      try {
        await load();
        delay = Math.min(10_000, Math.round(delay * 1.35));
        if (!stopped)
          timer = setTimeout(() => {
            void poll();
          }, delay);
      } catch (error) {
        if (!stopped) {
          setLoaded(true);
          setPollError(errorMessage(error));
          if (
            error instanceof ApiError &&
            [403, 404, 410].includes(error.status)
          ) {
            setDocument(null);
            setCandidates([]);
            setDrafts({});
            setOriginals([]);
          }
          if (error instanceof ApiError && error.status === 401)
            window.dispatchEvent(new Event("schoolflow-session-ended"));
        }
      }
    }
    const visible = () => {
      clearTimeout(timer);
      if (globalThis.document.visibilityState === "visible") {
        delay = 2000;
        void poll();
      }
    };
    void poll();
    globalThis.document.addEventListener("visibilitychange", visible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      globalThis.document.removeEventListener("visibilitychange", visible);
    };
  }, [load]);
  useEffect(() => {
    if (!analyticsAccepted || !candidates.length) return;
    void api("/v1/analytics/events", {
      method: "POST",
      body: {
        events: [
          {
            event_id: crypto.randomUUID(),
            name: "review_opened",
            occurred_at: new Date().toISOString(),
            properties: { candidate_count: candidates.length },
          },
        ],
      },
    }).catch(() => undefined);
  }, [analyticsAccepted, candidates.length]);
  async function showOriginal() {
    if (!document) return;
    const pageNumbers = document.pages.map((page) => page.page_number);
    if (!pageNumbers.length) return;
    setOriginals(
      await api(`/v1/documents/${id}/original-access`, {
        method: "POST",
        body: { page_numbers: pageNumbers },
      }),
    );
    setView("original");
  }
  async function saveDraft(candidate: Candidate) {
    const draft = drafts[candidate.id];
    if (!draft) return;
    const saved = await api<Candidate>(`/v1/candidates/${candidate.id}`, {
      method: "PUT",
      version: candidate.version,
      body: { value: draft.value, draft_variants: [] },
    });
    setCandidates((list) =>
      list.map((entry) => (entry.id === saved.id ? saved : entry)),
    );
    setDrafts((values) => ({
      ...values,
      [candidate.id]: { ...draft, dirty: false },
    }));
    operation.setMessage(
      "下書きを保存しました。まだ確定一覧には反映されていません。",
    );
  }
  async function confirm(documentOnly = false) {
    if (!document || !shared) return;
    const result = await api<{
      created_item_ids: string[];
      reused_item_ids: string[];
    }>(`/v1/documents/${id}/confirmations`, {
      method: "POST",
      version: document.version,
      body: {
        generation: document.current_generation,
        acknowledge_document_shared: true,
        save_document_only: documentOnly,
        selections: documentOnly
          ? []
          : selected.map((candidate) => ({
              candidate_id: candidate.id,
              candidate_version: candidate.version,
              operation: "create",
              target_item_id: null,
              expected_item_version: null,
              acknowledge_changes: false,
              client_item_key: drafts[candidate.id]!.key,
              variant_key: "shared",
              value: drafts[candidate.id]!.value,
            })),
      },
    });
    currentGeneration.current = -1;
    setShared(false);
    await load();
    await onConfirmed();
    operation.setMessage(
      documentOnly
        ? "資料のみを保存しました。候補は確定していません。"
        : `${result.created_item_ids?.length ?? selected.length}件を新規に確定しました。`,
    );
  }
  if (!loaded) return <Loading label="資料を読み込んでいます" />;
  if (!document)
    return (
      <>
        <Feedback error={pollError} />
        <button className="button secondary" onClick={onBack}>
          資料一覧へ戻る
        </button>
      </>
    );
  const active =
    job &&
    ["queued", "running", "retry_wait", "timeout_waiting"].includes(
      job.effective_status ?? job.status,
    );
  const canReview =
    document.original_state === "available" &&
    ["review_required", "confirmed"].includes(document.state);
  const canReanalyze =
    document.original_state === "available" &&
    ["review_required", "confirmed", "failed", "cancelled"].includes(
      document.state,
    );
  const needsAdditionalUsage = document.manual_reanalysis_count !== 0;
  return (
    <>
      <button className="button text back-button" onClick={onBack}>
        ← 資料一覧へ
      </button>
      <PageHeading eyebrow="DOCUMENT" title={document.title}>
        <span className={`status-badge ${document.state}`}>
          {stateLabels[document.state] ?? document.state}
        </span>
      </PageHeading>
      <Feedback
        error={operation.error || pollError}
        message={operation.message}
      />
      <div className="document-meta">
        <span>{document.selected_page_count}ページ</span>
        <span>解析世代 {document.current_generation}</span>
        <span>
          {document.visibility === "household"
            ? "家庭に保存済み"
            : "あなた専用の下書き"}
        </span>
        {document.original_expires_at && (
          <span>原本の保存期限：{timeLabel(document.original_expires_at)}</span>
        )}
      </div>
      {active && (
        <section className="panel processing-panel">
          <span className="spinner large" />
          <h2>
            {stateLabels[job.stage] ??
              stateLabels[job.effective_status] ??
              "処理中です"}
          </h2>
          <p>
            試行 {job.attempt_count} / 3 · この画面を離れても処理は続きます。
          </p>
          {job.next_retry_at && (
            <p>次回の再試行：{timeLabel(job.next_retry_at)}</p>
          )}
          <button
            className="button secondary"
            disabled={operation.busy}
            onClick={() => {
              if (
                window.confirm(
                  "解析を取り消しますか？すでに外部へ送信された内容は取り戻せません。",
                )
              )
                void operation.run(async () => {
                  operation.setMessage("取消要求中です。");
                  await api(`/v1/jobs/${job.id}/cancel`, {
                    method: "POST",
                    version: job.version,
                    body: {},
                  });
                  await load();
                });
            }}
          >
            解析を取り消す
          </button>
          <p className="field-note">
            外部処理が開始された試行は、1日の試行数から戻りません。
          </p>
        </section>
      )}
      {job?.error_code && (
        <section className="panel">
          <h2>{stateLabels[job.status] ?? "解析結果を確認してください"}</h2>
          <p>
            {errorMessage(
              new ApiError(job.error_code, "解析を完了できませんでした。", 422),
            )}
          </p>
          <div className="inline-actions">
            {job.retryable && (
              <button
                className="button secondary"
                disabled={operation.busy}
                onClick={() =>
                  void operation.run(async () => {
                    await api(`/v1/jobs/${job.id}/retry`, {
                      method: "POST",
                      version: job.version,
                      body: {
                        provider_config_version: config.provider_config_version,
                      },
                    });
                    await load();
                  })
                }
              >
                解析を再試行
              </button>
            )}
            <button className="button secondary" onClick={onManual}>
              手入力する
            </button>
          </div>
        </section>
      )}
      {document.state === "ready" && (
        <section className="panel">
          <h2>ファイルを受領しました</h2>
          <p>
            まだ安全検査・解析は完了していません。選択済みページがあれば解析を開始できます。
          </p>
          <button
            className="button primary"
            disabled={operation.busy || !document.selected_page_count}
            onClick={() =>
              void operation.run(async () => {
                await api(`/v1/documents/${id}/extractions`, {
                  method: "POST",
                  version: document.version,
                  body: {
                    purpose: "initial",
                    provider_config_version: config.provider_config_version,
                    accept_additional_document_charge: false,
                  },
                });
                await load();
              })
            }
          >
            選択ページの解析を開始
          </button>
        </section>
      )}
      {canReview && (
        <>
          <div className="review-tabs" role="tablist" aria-label="資料の表示">
            <button
              role="tab"
              aria-selected={view === "candidates"}
              className={view === "candidates" ? "active" : ""}
              onClick={() => setView("candidates")}
            >
              候補を確認 <span>{candidates.length}</span>
            </button>
            <button
              role="tab"
              aria-selected={view === "original"}
              className={view === "original" ? "active" : ""}
              disabled={
                document.original_state !== "available" || operation.busy
              }
              onClick={() => void operation.run(showOriginal)}
            >
              取り込んだ原本
            </button>
          </div>
          <div hidden={view !== "original"} className="original-pages">
            {originals.map((page) => (
              <figure className="panel" key={page.page_number}>
                <figcaption>
                  取込 {page.page_number}ページ目（元ファイル{" "}
                  {document.pages.find(
                    (item) => item.page_number === page.page_number,
                  )?.source_page_number ?? page.page_number}
                  ページ）
                </figcaption>
                <img
                  src={page.url}
                  alt={`取り込んだ原本の${page.page_number}ページ目`}
                />
                <p className="field-note">
                  表示できない場合は「取り込んだ原本」を押して、権限とURLを再確認してください。
                </p>
              </figure>
            ))}
          </div>
          <div hidden={view !== "candidates"}>
            {!candidates.length && (
              <section className="panel empty-candidates">
                <Icon name="document" size={32} />
                <h2>行動候補を見つけられませんでした</h2>
                <p>
                  対応が不要という意味ではありません。原文を確認し、必要な内容は手入力してください。
                </p>
                <button className="button secondary" onClick={onManual}>
                  手入力する
                </button>
              </section>
            )}
            <p className="review-intro">
              内容と根拠を確認して、登録する候補にチェックしてください。
              <strong>本人の確認前に予定へ登録されることはありません。</strong>
            </p>
            {candidates.map((candidate, index) => {
              const draft = drafts[candidate.id];
              if (!draft) return null;
              const applied = candidate.created_item_ids?.length > 0;
              return (
                <article
                  key={candidate.id}
                  className={`candidate-card panel ${draft.selected ? "selected" : ""}`}
                >
                  <div className="candidate-top">
                    <label className="check-row candidate-selection">
                      <input
                        type="checkbox"
                        disabled={applied || operation.busy}
                        checked={draft.selected}
                        onChange={(event) =>
                          setDrafts((current) => ({
                            ...current,
                            [candidate.id]: {
                              ...draft,
                              selected: event.target.checked,
                            },
                          }))
                        }
                      />
                      <span>
                        {applied
                          ? "確定済み"
                          : `候補 ${index + 1} を新規登録する`}
                      </span>
                    </label>
                    <span className={`type-badge ${draft.value.type}`}>
                      {typeLabels[draft.value.type]}
                    </span>
                  </div>
                  <h2>{draft.value.title}</h2>
                  <p className="candidate-date">{actionDate(draft.value)}</p>
                  {!!candidate.issues?.length && (
                    <div className="issues">
                      <strong>確認課題 {candidate.issues.length}件</strong>
                      <ul>
                        {candidate.issues.map((issue, issueIndex) => (
                          <li key={`${issue.code}-${issueIndex}`}>
                            {issue.message}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <details className="evidence" open>
                    <summary>原文の根拠を見る</summary>
                    {candidate.evidence?.length ? (
                      candidate.evidence.map((evidence, evidenceIndex) => (
                        <div key={evidenceIndex}>
                          <blockquote>{evidence.excerpt}</blockquote>
                          <p className="field-note">
                            取込 {evidence.page_number}ページ目（元ファイル{" "}
                            {evidence.source_page_number}ページ） ·{" "}
                            {evidence.verified
                              ? "OCR原文と一致を確認"
                              : "位置・一致を特定できません。原本で確認してください。"}
                          </p>
                        </div>
                      ))
                    ) : (
                      <p>
                        対応する根拠を取得できませんでした。原本を確認してください。
                      </p>
                    )}
                  </details>
                  {!applied && (
                    <details className="candidate-edit" open={draft.selected}>
                      <summary>
                        <Icon name="edit" size={16} />
                        内容を確認・修正する
                        {draft.dirty && <span className="unsaved">未保存</span>}
                      </summary>
                      <ActionEditor
                        value={draft.value}
                        issues={candidate.issues}
                        disabled={operation.busy}
                        onChange={(value) =>
                          setDrafts((current) => ({
                            ...current,
                            [candidate.id]: { ...draft, value, dirty: true },
                          }))
                        }
                      />
                      <button
                        className="button secondary small"
                        disabled={operation.busy || !draft.dirty}
                        onClick={() =>
                          void operation.run(() => saveDraft(candidate))
                        }
                      >
                        下書き保存
                      </button>
                    </details>
                  )}
                  <details className="suggested-value">
                    <summary>AIが提案した元の値</summary>
                    <p>{candidate.suggested.title}</p>
                    <p>{actionDate(candidate.suggested)}</p>
                    <p>{candidate.suggested.date_expression}</p>
                    <p>{candidate.suggested.condition_text}</p>
                  </details>
                </article>
              );
            })}
            <section className="panel confirm-panel">
              <h2>選択した内容を確定</h2>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={shared}
                  onChange={(event) => setShared(event.target.checked)}
                />
                <span>
                  取り込んだ全{document.selected_page_count}ページ
                  {document.pages.length
                    ? `（元ページ ${document.pages.map((page) => page.source_page_number).join("・")}）`
                    : ""}
                  と、選択した確定内容を家庭へ保存します。原本には選ばなかった候補以外の内容も含まれます。初回確定から30日で原本を削除予定とすることを確認しました。
                </span>
              </label>
              <div className="confirm-sticky">
                <span>新規 {selected.length}件</span>
                <button
                  className="button primary"
                  disabled={operation.busy || !shared || !selected.length}
                  onClick={() => void operation.run(() => confirm())}
                >
                  {operation.busy
                    ? "確認中…"
                    : `選択した${selected.length}件を確定`}
                </button>
              </div>
              <button
                className="button text"
                disabled={operation.busy || !shared}
                onClick={() => void operation.run(() => confirm(true))}
              >
                候補を確定せず、資料のみ保存
              </button>
            </section>
          </div>
        </>
      )}
      {canReanalyze && (
        <details className="panel">
          <summary>解析をやり直す</summary>
          <p>
            選択済みのページをもう一度解析します。確定済みの項目は変更されません。未確定の候補・下書きは新しい解析結果に切り替わります。
          </p>
          <p>
            {document.manual_reanalysis_count === 0
              ? "この資料は、あと1回まで追加の文書・ページ枠を消費せずに再解析できます。"
              : document.manual_reanalysis_count === undefined
                ? "1資料につき再解析1回目は追加枠なし、2回目以降は追加の文書・ページ枠を消費します。"
                : `追加利用枠として1文書・${document.selected_page_count}ページを消費します。`}
            日次の解析試行数と処理予算は、再解析でも検査します。
          </p>
          <label className="check-row">
            <input
              type="checkbox"
              checked={reanalysisAccepted}
              onChange={(event) => setReanalysisAccepted(event.target.checked)}
            />
            <span>
              未確定の候補・編集を置き換えて、選択済みページを再解析することを確認しました。
            </span>
          </label>
          {needsAdditionalUsage && (
            <label className="check-row">
              <input
                type="checkbox"
                checked={additionalUsageAccepted}
                onChange={(event) =>
                  setAdditionalUsageAccepted(event.target.checked)
                }
              />
              <span>
                追加枠が必要な場合、1文書・{document.selected_page_count}
                ページの利用枠を消費することに同意します。
              </span>
            </label>
          )}
          <button
            className="button secondary"
            disabled={
              operation.busy ||
              !reanalysisAccepted ||
              (needsAdditionalUsage && !additionalUsageAccepted)
            }
            onClick={() =>
              void operation.run(async () => {
                await api(`/v1/documents/${id}/extractions`, {
                  method: "POST",
                  version: document.version,
                  body: {
                    purpose: "user_reanalysis",
                    provider_config_version: config.provider_config_version,
                    accept_additional_document_charge: additionalUsageAccepted,
                  },
                });
                currentGeneration.current = -1;
                setCandidates([]);
                setDrafts({});
                setOriginals([]);
                setView("candidates");
                setShared(false);
                setReanalysisAccepted(false);
                setAdditionalUsageAccepted(false);
                await load();
                await onConfirmed();
                operation.setMessage(
                  "再解析を受け付けました。確定済みの項目は変更していません。",
                );
              })
            }
          >
            確認して再解析する
          </button>
        </details>
      )}
      <section className="panel document-danger">
        <h2>資料の保存・削除</h2>
        <p>
          {document.original_state === "available"
            ? "原本だけの削除では、確定項目は残ります。"
            : "原本は削除済み、削除受付済み、または保存期限切れです。"}
        </p>
        <DeletionControl
          targetType="document_original"
          available={document.original_state === "available"}
          targetId={id}
          label="原本だけを削除"
          onDeleted={async () => {
            setOriginals([]);
            setView("candidates");
            await load();
            await onConfirmed();
          }}
        />
        <DeletionControl
          targetType="document_with_items"
          targetId={id}
          label="資料と関連する確定項目を削除"
          onDeleted={async () => {
            await onConfirmed();
            onBack();
          }}
        />
      </section>
    </>
  );
}
