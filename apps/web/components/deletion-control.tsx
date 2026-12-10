"use client";
import { useState } from "react";
import { api } from "../lib/api";
import type { DeletionPreview } from "../lib/types";
import { Feedback, useOperation } from "./shared";

export function DeletionControl({
  targetType,
  targetId,
  label,
  onDeleted,
  available = true,
}: {
  targetType:
    | "document_original"
    | "document_with_items"
    | "item"
    | "household"
    | "account";
  targetId: string;
  label: string;
  onDeleted: () => Promise<void>;
  available?: boolean;
}) {
  const operation = useOperation();
  const [preview, setPreview] = useState<DeletionPreview | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [result, setResult] = useState<{
    id: string;
    status: string;
    active_delete_deadline?: string;
    backup_delete_deadline?: string;
  } | null>(null);
  async function confirm() {
    if (!preview || !accepted) return;
    let recent_auth_token: string | null = null;
    if (targetType === "account" || targetType === "household") {
      const proof = await api<{ recent_auth_token: string }>(
        "/v1/auth/recent-proof",
        {
          method: "POST",
          body: { purpose: `${targetType}_delete`, target_id: targetId },
        },
      );
      recent_auth_token = proof.recent_auth_token;
    }
    const deletion = await api<{
      id: string;
      status: string;
      active_delete_deadline?: string;
      backup_delete_deadline?: string;
    }>("/v1/deletions", {
      method: "POST",
      body: {
        preview_token: preview.preview_token,
        acknowledge_irreversible: true,
        recent_auth_token,
      },
    });
    setResult(deletion);
    setPreview(null);
    await onDeleted();
  }
  if (!available && !result && !preview) return null;
  return (
    <div className="deletion-control">
      <Feedback error={operation.error} />
      {result ? (
        <div className="notice">
          <strong>
            {result.status === "completed"
              ? "削除済み"
              : "削除を受け付けました"}
          </strong>
          <p>
            対象へのアクセスを停止しました。通常データの物理削除は24時間以内、バックアップの残存は35日以内です。
          </p>
          <p className="field-note">受付ID: {result.id}</p>
          {targetType !== "account" && (
            <button
              className="button secondary small"
              onClick={() =>
                void operation.run(async () =>
                  setResult(await api(`/v1/deletions/${result.id}`)),
                )
              }
            >
              削除状況を確認
            </button>
          )}
        </div>
      ) : !preview ? (
        <button
          className="button danger-text"
          disabled={operation.busy}
          onClick={() =>
            void operation.run(async () => {
              setPreview(
                await api("/v1/deletions/preview", {
                  method: "POST",
                  body: { target_type: targetType, target_id: targetId },
                }),
              );
              setAccepted(false);
            })
          }
        >
          {label}
        </button>
      ) : (
        <div
          className="delete-preview"
          role="region"
          aria-label="削除内容の確認"
        >
          <h3>{label}</h3>
          <p>
            削除対象：資料 {preview.document_count}件 / 確定項目{" "}
            {preview.item_count}件
          </p>
          <p>残る確定項目：{preview.shared_items_retained}件</p>
          {targetType === "document_original" && (
            <p>原本だけを削除します。確定項目と保存済みの根拠は残ります。</p>
          )}
          {(targetType === "account" || targetType === "household") && (
            <p>
              10分以内の再認証が必要です。求められた場合はログアウト後、同じアカウントで再度認証してください。
            </p>
          )}
          <p>
            削除の受付後はただちに閲覧できなくなります。外部カレンダーに渡したコピーは、カレンダー側で削除してください。
          </p>
          <label className="check-row">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(event) => setAccepted(event.target.checked)}
            />
            <span>削除の範囲と、元に戻せないことを確認しました。</span>
          </label>
          <div className="inline-actions">
            <button
              className="button danger"
              disabled={!accepted || operation.busy}
              onClick={() => void operation.run(confirm)}
            >
              {operation.busy ? "削除を受付中…" : "確認した内容を削除する"}
            </button>
            <button
              className="button secondary"
              disabled={operation.busy}
              onClick={() => setPreview(null)}
            >
              戻る
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
