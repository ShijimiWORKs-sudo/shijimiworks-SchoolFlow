"use client";
import { useState } from "react";
import { ApiError, errorMessage } from "../lib/api";
import { Icon } from "./icons";

export function useOperation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await task();
    } catch (cause) {
      setError(errorMessage(cause));
      if (cause instanceof ApiError && cause.status === 401)
        window.dispatchEvent(new Event("schoolflow-session-ended"));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, message, setError, setMessage, run };
}
export function Feedback({
  error,
  message,
}: {
  error?: string;
  message?: string;
}) {
  return (
    <>
      {error && (
        <div className="feedback error" role="alert">
          <strong>操作を確認してください</strong>
          <p>{error}</p>
        </div>
      )}
      {message && (
        <div className="feedback success" role="status">
          <Icon name="check" />
          <span>{message}</span>
        </div>
      )}
    </>
  );
}
export function PageHeading({
  eyebrow,
  title,
  description,
  children,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="page-heading">
      <div>
        {eyebrow && <p className="eyebrow">{eyebrow}</p>}
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      {children}
    </div>
  );
}
export function Empty({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon name="leaf" size={30} />
      </span>
      <h3>{title}</h3>
      {children}
    </div>
  );
}
export function Loading({ label = "読み込み中です" }: { label?: string }) {
  return (
    <div className="loading" role="status">
      <span className="spinner" />
      {label}
    </div>
  );
}
