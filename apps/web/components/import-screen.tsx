"use client";
import { useEffect, useRef, useState } from "react";
import { api, upload } from "../lib/api";
import type {
  Consent,
  DocumentRecord,
  ImportReceipt,
  PublicConfig,
  Usage,
} from "../lib/types";
import { Icon } from "./icons";
import { Feedback, PageHeading, useOperation } from "./shared";

type ChosenFile = {
  key: string;
  file: File;
  rotation: number;
  preview: string;
};
export function ConsentPanel({
  config,
  consent,
  onChanged,
}: {
  config: PublicConfig;
  consent?: Consent;
  onChanged: () => Promise<void>;
}) {
  const operation = useOperation();
  const [checked, setChecked] = useState(false);
  const current =
    consent?.accepted &&
    consent.provider_config_version === config.provider_config_version;
  return (
    <section className="consent-panel">
      <div className="section-title">
        <Icon name="shield" />
        <h2>OCR・AIへの送信について</h2>
      </div>
      {config.mode !== "live" ? (
        <p>
          現在は<strong>合成資料専用のローカル検証</strong>
          です。外部OCR・AIへ送信しません。下の同意操作は、送信可否の制御を検証するために記録します。
        </p>
      ) : (
        <>
          <p>
            選択したページの画像をOCRへ、読み取った文字と候補整理に必要な情報をAIへ送信します。元PDFの未選択ページは送信しません。
          </p>
          {config.providers?.length ? (
            <dl className="provider-list">
              {config.providers.map((provider) => (
                <div key={provider.name}>
                  <dt>{provider.name}</dt>
                  <dd>
                    {provider.region} · {provider.retention}
                  </dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="notice">
              処理先・地域・保持条件は、運用者が設定した同意文書を確認してください。条件が確認できない場合は実資料の送信を控え、手入力を利用してください。
            </p>
          )}
        </>
      )}
      <p className="field-note">
        原本は未確定の間は非公開です。初回確定から30日で削除予定になります。同意は設定で撤回できます。送信済み内容の処理先での保持・削除は、各処理先の契約条件に従います。
      </p>
      <p className="field-note">
        説明の版: {config.notice_version ?? "v1.0"} ／ 処理設定:{" "}
        {config.provider_config_version ?? "未設定"}
      </p>
      <Feedback error={operation.error} />
      {current ? (
        <p className="accepted">
          <Icon name="check" size={18} />
          現在の説明に同意済みです
        </p>
      ) : (
        <>
          <label className="check-row">
            <input
              type="checkbox"
              checked={checked}
              onChange={(event) => setChecked(event.target.checked)}
            />
            <span>
              送信する情報・処理先・保存と削除の説明を確認し、OCR・AI処理に同意します。
            </span>
          </label>
          <button
            className="button secondary"
            disabled={!checked || operation.busy}
            onClick={() =>
              void operation.run(async () => {
                await api("/v1/me/consents/ai_processing", {
                  method: "PUT",
                  version: consent?.version ?? 1,
                  body: {
                    accepted: true,
                    notice_version: config.notice_version ?? "v1.0",
                    provider_config_version: config.provider_config_version,
                  },
                });
                await onChanged();
              })
            }
          >
            同意を保存する
          </button>
        </>
      )}
    </section>
  );
}

export function ImportScreen({
  config,
  consent,
  usage,
  onConsentChanged,
  onImported,
  onManual,
}: {
  config: PublicConfig;
  consent?: Consent;
  usage?: Usage;
  onConsentChanged: () => Promise<void>;
  onImported: (documentId: string) => void;
  onManual: () => void;
}) {
  const operation = useOperation();
  const [files, setFiles] = useState<ChosenFile[]>([]);
  const [title, setTitle] = useState("");
  const [pagesText, setPagesText] = useState("1");
  const [rotations, setRotations] = useState<Record<number, number>>({});
  const [stage, setStage] = useState("");
  const [receipt, setReceipt] = useState<ImportReceipt | null>(null);
  const clientKey = useRef("");
  const previewUrls = useRef<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const isPdf = files.length === 1 && files[0]?.file.type === "application/pdf";
  const pdfPages = pagesText
    .split(/[,、\s]+/)
    .filter(Boolean)
    .map(Number);
  const selectedCount = isPdf ? pdfPages.length : files.length;
  const pagesValid =
    !isPdf ||
    (pdfPages.length >= 1 &&
      pdfPages.length <= 5 &&
      new Set(pdfPages).size === pdfPages.length &&
      pdfPages.every(
        (page) => Number.isInteger(page) && page >= 1 && page <= 50,
      ));
  const totalBytes = files.reduce((sum, entry) => sum + entry.file.size, 0);
  const currentConsent =
    consent?.accepted &&
    consent.provider_config_version === config.provider_config_version;
  useEffect(
    () => () => {
      previewUrls.current.forEach((url) => URL.revokeObjectURL(url));
    },
    [],
  );
  function choose(next: File[]) {
    operation.setError("");
    const pdfs = next.filter((file) => file.type === "application/pdf");
    if (!next.length) return;
    if (next.length > 5 || (pdfs.length && next.length !== 1))
      return operation.setError(
        "画像は最大5枚、PDFは1ファイルです。画像とPDFは別々に取り込んでください。",
      );
    if (
      next.some(
        (file) =>
          !["image/jpeg", "image/png", "application/pdf"].includes(file.type),
      )
    )
      return operation.setError(
        "JPEG・PNG・PDFを選んでください。HEICには対応していません。",
      );
    if (next.reduce((sum, file) => sum + file.size, 0) > 20_000_000)
      return operation.setError("1回の取込は合計20,000,000バイトまでです。");
    previewUrls.current.forEach((url) => URL.revokeObjectURL(url));
    const selectedFiles = next.map((file) => ({
      key: crypto.randomUUID(),
      file,
      rotation: 0,
      preview: URL.createObjectURL(file),
    }));
    previewUrls.current = selectedFiles.map((entry) => entry.preview);
    setFiles(selectedFiles);
    setReceipt(null);
    clientKey.current = crypto.randomUUID();
    setRotations({});
    setPagesText("1");
  }
  async function start() {
    if (!pagesValid || !currentConsent || !files.length) return;
    setStage("アップロード先を準備中");
    let current = receipt;
    if (!current) {
      current = await api<ImportReceipt>("/v1/imports", {
        method: "POST",
        body: {
          client_document_key: clientKey.current,
          title: title.trim() || "取り込んだお知らせ",
          files: files.map((entry) => ({
            client_file_key: entry.key,
            media_type: entry.file.type,
            byte_count: entry.file.size,
          })),
        },
      });
      setReceipt(current);
    }
    let document = await api<DocumentRecord>(
      `/v1/documents/${current.document.id}`,
    );
    if (document.state === "uploading") {
      for (let index = 0; index < files.length; index++) {
        const entry = files[index]!;
        const target = current.upload_targets.find(
          (item) => item.client_file_key === entry.key,
        );
        if (!target) throw new Error("Upload target unavailable");
        setStage(`アップロード中 ${index + 1} / ${files.length}`);
        await upload(target.upload_url, entry.file, target.headers);
      }
      document = await api<DocumentRecord>(`/v1/documents/${document.id}`);
      setStage("受領を確認中");
      document = await api<DocumentRecord>(
        `/v1/documents/${document.id}/upload-complete`,
        {
          method: "POST",
          version: document.version,
          body: { uploaded_file_keys: files.map((entry) => entry.key) },
        },
      );
    }
    if (document.state === "ready") {
      const pages = isPdf
        ? pdfPages.map((page) => ({
            client_file_key: files[0]!.key,
            source_page_number: page,
            rotation: rotations[page] ?? 0,
          }))
        : files.map((entry) => ({
            client_file_key: entry.key,
            source_page_number: 1,
            rotation: entry.rotation,
          }));
      setStage("対象ページを保存中");
      document = await api<DocumentRecord>(
        `/v1/documents/${document.id}/selections`,
        { method: "PUT", version: document.version, body: { pages } },
      );
      setStage("解析を予約中");
      await api(`/v1/documents/${document.id}/extractions`, {
        method: "POST",
        version: document.version,
        body: {
          purpose: "initial",
          provider_config_version: config.provider_config_version,
          accept_additional_document_charge: false,
        },
      });
    }
    setStage("");
    onImported(document.id);
  }
  return (
    <>
      <PageHeading
        eyebrow="IMPORT"
        title="お知らせを取り込む"
        description="必要なページを選んで、確認用の候補を作ります。"
      >
        <button className="button secondary" onClick={onManual}>
          <Icon name="edit" size={18} />
          手入力する
        </button>
      </PageHeading>
      <Feedback error={operation.error} />
      <div className="import-columns">
        <div className="panel">
          <h2>
            <span className="step-number">1</span>ファイルを選ぶ
          </h2>
          <p className="muted">
            JPEG・PNG 最大5枚、またはPDF 1ファイル。合計20MBまで。
          </p>
          {config.mode !== "live" && (
            <div className="fixture-downloads">
              <strong>合成資料をダウンロード</strong>
              <p>同梱の合成資料だけが検証用adapterで解析されます。</p>
              <div className="inline-actions">
                {["png", "jpg", "pdf"].map((extension) => (
                  <a
                    key={extension}
                    href={`/v1/fixtures/synthetic-notice.${extension}`}
                    download
                    className="button small secondary"
                  >
                    {extension.toUpperCase()}
                  </a>
                ))}
              </div>
            </div>
          )}
          <input
            ref={fileInput}
            className="visually-hidden"
            type="file"
            accept="image/jpeg,image/png,application/pdf"
            multiple
            aria-label="取り込むファイル"
            onChange={(event) => choose(Array.from(event.target.files ?? []))}
            disabled={operation.busy || !!receipt}
          />
          <button
            className="drop-zone"
            disabled={operation.busy || !!receipt}
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="upload" size={30} />
            <strong>
              {files.length ? "ファイルを選び直す" : "ファイルを選択"}
            </strong>
            <span>スマートフォンの写真・ファイルから</span>
          </button>
          {files.map((entry, index) => (
            <div className="chosen-file" key={entry.key}>
              <Icon name="document" />
              <div>
                <strong>{entry.file.name}</strong>
                <span>{(entry.file.size / 1_000_000).toFixed(2)} MB</span>
              </div>
              {!isPdf && (
                <>
                  <label className="compact-field">
                    <span className="visually-hidden">
                      {index + 1}枚目の回転
                    </span>
                    <select
                      disabled={!!receipt || operation.busy}
                      value={entry.rotation}
                      onChange={(event) =>
                        setFiles((values) =>
                          values.map((item) =>
                            item.key === entry.key
                              ? {
                                  ...item,
                                  rotation: Number(event.target.value),
                                }
                              : item,
                          ),
                        )
                      }
                    >
                      {[0, 90, 180, 270].map((angle) => (
                        <option key={angle} value={angle}>
                          {angle}°
                        </option>
                      ))}
                    </select>
                  </label>
                  {index > 0 && (
                    <button
                      className="button icon"
                      aria-label={`${index + 1}枚目を前へ`}
                      disabled={!!receipt || operation.busy}
                      onClick={() =>
                        setFiles((values) => {
                          const updated = [...values];
                          [updated[index - 1], updated[index]] = [
                            updated[index]!,
                            updated[index - 1]!,
                          ];
                          return updated;
                        })
                      }
                    >
                      ↑
                    </button>
                  )}
                </>
              )}
            </div>
          ))}
          {!!files.length && (
            <>
              <p className="field-note">
                合計 {totalBytes.toLocaleString("ja-JP")} バイト
              </p>
              <h2>
                <span className="step-number">2</span>対象ページを確認
              </h2>
              {isPdf ? (
                <>
                  <label className="field">
                    <span>
                      元PDFのページ番号 <small>1〜5ページ選択</small>
                    </span>
                    <input
                      value={pagesText}
                      disabled={!!receipt || operation.busy}
                      onChange={(event) => setPagesText(event.target.value)}
                      placeholder="例：1, 3, 5"
                      inputMode="text"
                    />
                  </label>
                  <p className="field-note">
                    下のPDFでページを確認し、読み取る順に番号を入力してください。元PDFは最大50ページです。安全検査で実際のページ数・暗号化・破損を確認します。
                  </p>
                  {!pagesValid && (
                    <p className="inline-error">
                      1〜50の番号を重複なく、最大5つ入力してください。
                    </p>
                  )}
                  <object
                    className="pdf-preview"
                    type="application/pdf"
                    data={files[0]!.preview}
                    aria-label="選択した元PDFのローカルプレビュー"
                  >
                    <a
                      href={files[0]!.preview}
                      target="_blank"
                      rel="noreferrer"
                    >
                      PDFを別の画面で確認する
                    </a>
                  </object>
                  {pagesValid &&
                    pdfPages.map((page, index) => (
                      <div key={page} className="selection-row">
                        <span>
                          取込 {index + 1}ページ目 ← 元PDF {page}ページ
                        </span>
                        <select
                          aria-label={`元PDF${page}ページの回転`}
                          value={rotations[page] ?? 0}
                          disabled={!!receipt || operation.busy}
                          onChange={(event) =>
                            setRotations((current) => ({
                              ...current,
                              [page]: Number(event.target.value),
                            }))
                          }
                        >
                          {[0, 90, 180, 270].map((angle) => (
                            <option key={angle} value={angle}>
                              {angle}°
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                </>
              ) : (
                <div className="image-previews">
                  {files.map((entry, index) => (
                    <figure key={entry.key}>
                      <img
                        src={entry.preview}
                        alt={`取込${index + 1}ページ目のプレビュー`}
                        style={{ transform: `rotate(${entry.rotation}deg)` }}
                      />
                      <figcaption>取込 {index + 1}ページ目</figcaption>
                    </figure>
                  ))}
                </div>
              )}
              <label className="field">
                <span>資料のタイトル</span>
                <input
                  value={title}
                  maxLength={120}
                  disabled={!!receipt || operation.busy}
                  onChange={(event) => setTitle(event.target.value)}
                  placeholder="例：12月のお知らせ"
                />
              </label>
            </>
          )}
        </div>
        <div className="import-aside">
          <ConsentPanel
            config={config}
            consent={consent}
            onChanged={onConsentChanged}
          />
          <section className="panel start-panel">
            <h2>
              <span className="step-number">3</span>選択ページを読み取る
            </h2>
            <p>
              <strong>{selectedCount}ページ</strong>
              を取り込みます。候補はあなた専用の下書きです。
            </p>
            {usage && (
              <p className="field-note">
                検証枠の残り：
                {Math.max(
                  0,
                  usage.document_limit -
                    usage.documents_used -
                    usage.documents_reserved,
                )}
                文書 /{" "}
                {Math.max(
                  0,
                  usage.page_limit - usage.pages_used - usage.pages_reserved,
                )}
                ページ
              </p>
            )}
            <button
              className="button primary full"
              disabled={
                operation.busy ||
                !files.length ||
                !pagesValid ||
                !currentConsent ||
                usage?.limit_reason === "budget"
              }
              onClick={() => void operation.run(start)}
            >
              {operation.busy ? stage || "処理中…" : "選択したページを読み取る"}
              <Icon name="arrow" size={18} />
            </button>
            {receipt && (
              <button
                className="button text full"
                disabled={operation.busy}
                onClick={() => onImported(receipt.document.id)}
              >
                受領済みの資料を開く
              </button>
            )}
            <p className="field-note">
              読み取った内容は、あなたが確認・確定するまで予定やICSに入りません。
            </p>
          </section>
        </div>
      </div>
    </>
  );
}
