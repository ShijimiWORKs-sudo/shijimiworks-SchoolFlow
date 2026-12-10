"use client";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { PublicConfig } from "../lib/types";
import { Icon } from "./icons";
import { Feedback, useOperation } from "./shared";

export function AuthScreen({
  config,
  onAuthenticated,
}: {
  config: PublicConfig;
  onAuthenticated: () => Promise<void>;
}) {
  const operation = useOperation();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [challenge, setChallenge] = useState("");
  const [retryUntil, setRetryUntil] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [sample, setSample] = useState(false);
  useEffect(() => {
    const id = window.setInterval(
      () =>
        setRemaining(Math.max(0, Math.ceil((retryUntil - Date.now()) / 1000))),
      1000,
    );
    return () => clearInterval(id);
  }, [retryUntil]);
  async function bootstrap(displayName: string) {
    await api("/v1/me/bootstrap", {
      method: "POST",
      body: { display_name: displayName },
    });
    await onAuthenticated();
  }
  return (
    <div className="auth-layout">
      <section className="auth-story">
        <p className="eyebrow">学校からのお知らせに、ひと呼吸。</p>
        <h1>
          「忘れない」を、
          <br />
          家族の日常に。
        </h1>
        <p className="auth-lead">
          プリントの中の予定、持ち物、提出物。
          <br />
          SchoolFlowが候補を整理し、
          <br />
          あなたの確認で、家庭の予定になります。
        </p>
        <div className="story-sheet">
          <div className="sheet-label">
            <Icon name="document" />
            <span>学校からのお知らせ</span>
          </div>
          <div className="sheet-lines">
            <i />
            <i />
            <i />
          </div>
          <div className="story-arrow">↓</div>
          <div className="story-task">
            <span className="type-badge task">提出・対応</span>
            <strong>面談の希望日を提出</strong>
            <span>12月18日 · あなたが確認して確定</span>
          </div>
          <span className="sample-caption">画面イメージ・合成データ</span>
        </div>
        <p className="privacy-line">
          <Icon name="shield" size={18} />
          確認するまで、候補は予定に反映されません。
        </p>
      </section>
      <section className="auth-panel panel">
        <span className="pilot-label">P0 · 招待制の検証版</span>
        <h2>SchoolFlowをはじめる</h2>
        <p className="muted">
          事前に参加の案内を受けたアカウントで認証してください。
        </p>
        <Feedback error={operation.error} message={operation.message} />
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void operation.run(async () => {
              if (challenge) {
                await api("/auth/otp/verify", {
                  method: "POST",
                  body: { challenge_id: challenge, code },
                });
                await bootstrap(name || "利用者");
              } else {
                const result = await api<{
                  challenge_id: string;
                  retry_after_seconds: number;
                }>("/auth/otp/request", {
                  method: "POST",
                  body: { email: email.trim() },
                });
                setChallenge(result.challenge_id);
                setRetryUntil(Date.now() + result.retry_after_seconds * 1000);
                operation.setMessage(
                  "送信可能な場合、認証コードをメールでお送りします。",
                );
              }
            });
          }}
        >
          <fieldset disabled={operation.busy}>
            {!challenge && (
              <>
                <label className="field">
                  <span>
                    表示名 <small>必須</small>
                  </span>
                  <input
                    autoComplete="nickname"
                    value={name}
                    maxLength={50}
                    required
                    onChange={(event) => setName(event.target.value)}
                    placeholder="呼び名で大丈夫です"
                  />
                </label>
                <label className="field">
                  <span>
                    メールアドレス <small>必須</small>
                  </span>
                  <input
                    type="email"
                    autoComplete="email"
                    value={email}
                    maxLength={254}
                    required
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@example.jp"
                  />
                </label>
              </>
            )}
            {challenge && (
              <label className="field">
                <span>
                  メールの認証コード <small>必須</small>
                </span>
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  required
                  maxLength={10}
                  onChange={(event) => setCode(event.target.value)}
                  placeholder="認証コードを入力"
                />
              </label>
            )}
            <details className="privacy-details">
              <summary>利用とプライバシーについて（v1.0）</summary>
              <p>
                招待制の検証サービスです。AIの結果には誤りがあり、予定や金額は原文を確認して確定してください。原本と候補は個別に管理し、確定した内容だけを家庭の一覧へ登録します。
              </p>
              <p>
                実資料を外部OCR・AIへ送信するときは、処理先・地域・保持条件を別途提示し、明示的な同意を求めます。任意の利用計測は拒否できます。設定から同意撤回・データ削除を行えます。
              </p>
            </details>
            <label className="check-row">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(event) => setAccepted(event.target.checked)}
                required
              />
              <span>
                利用とプライバシーの説明（v1.0）を確認し、同意します。
              </span>
            </label>
            <button
              className="button primary full"
              disabled={!accepted || operation.busy}
            >
              {operation.busy
                ? "確認中…"
                : challenge
                  ? "コードを確認して進む"
                  : "認証コードを送る"}
              <Icon name="arrow" size={18} />
            </button>
          </fieldset>
        </form>
        {challenge && (
          <button
            className="button text full"
            disabled={remaining > 0 || operation.busy}
            onClick={() => {
              setChallenge("");
              setCode("");
            }}
          >
            {remaining > 0
              ? `再送まで ${remaining} 秒`
              : "メールを確認・コードを再送する"}
          </button>
        )}
        {config.mode !== "live" && (
          <div className="local-login">
            <strong>合成データで動作を確認</strong>
            <p>
              メール認証を行わない、ローカル専用の検証アカウントです。実資料は投入しないでください。
            </p>
            <button
              className="button secondary full"
              disabled={!accepted || operation.busy}
              onClick={() =>
                void operation.run(async () => {
                  await api("/auth/local-fixture", {
                    method: "POST",
                    body: { identity: "parent-a" },
                  });
                  await bootstrap("検証ユーザーA");
                })
              }
            >
              検証アカウントAで入る
            </button>
            <button
              className="button text full"
              disabled={!accepted || operation.busy}
              onClick={() =>
                void operation.run(async () => {
                  await api("/auth/local-fixture", {
                    method: "POST",
                    body: { identity: "parent-b" },
                  });
                  await bootstrap("検証ユーザーB");
                })
              }
            >
              別家庭の検証アカウントBで入る
            </button>
          </div>
        )}
        <button className="button text full" onClick={() => setSample(!sample)}>
          認証せずに合成サンプルを見る
        </button>
        {sample && (
          <div className="sample-card">
            <span className="type-badge task">合成サンプル</span>
            <h3>面談の希望日を提出</h3>
            <blockquote>
              「12月18日までに、希望日を記入して提出してください。」
            </blockquote>
            <p>
              候補の期限・タイトルを原文と比べて修正し、選んだ内容だけを確定します。このサンプルは保存も外部送信もされません。
            </p>
          </div>
        )}
      </section>
    </div>
  );
}

export function HouseholdSetup({
  onCreated,
}: {
  onCreated: () => Promise<void>;
}) {
  const operation = useOperation();
  const [name, setName] = useState("");
  return (
    <section className="onboarding panel">
      <p className="eyebrow">最初の設定 · 1 / 1</p>
      <h1>家庭のスペースを作る</h1>
      <p>
        この検証版は1家庭・1利用者で使えます。家庭名に実名を使う必要はありません。
      </p>
      <Feedback error={operation.error} />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void operation.run(async () => {
            await api("/v1/households", {
              method: "POST",
                body: { name: name.trim(), timezone: "Asia/Tokyo" },
            });
            await onCreated();
          });
        }}
      >
        <label className="field">
          <span>
            家庭名 <small>必須</small>
          </span>
          <input
            required
            maxLength={50}
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="例：わが家"
          />
        </label>
        <p className="notice">
          検証利用枠は初回開始から14日間・50文書／150ページです。家庭を作り直しても再付与されません。
        </p>
        <button className="button primary full" disabled={operation.busy}>
          {operation.busy ? "作成中…" : "家庭を作成する"}
        </button>
      </form>
    </section>
  );
}
