"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  ApiError,
  asList,
  errorMessage,
  listPage,
  resetClient,
  setCsrf,
} from "../lib/api";
import { actionDate, timeLabel } from "../lib/dates";
import { cacheConfirmed, clearCache, readCache } from "../lib/offline";
import {
  stateLabels,
  typeLabels,
  type Consent,
  type Dashboard,
  type DocumentRecord,
  type Household,
  type Item,
  type Profile,
  type PublicConfig,
  type Usage,
} from "../lib/types";
import { AuthScreen, HouseholdSetup } from "./auth-screen";
import { DocumentScreen } from "./document-screen";
import { Icon } from "./icons";
import { ImportScreen } from "./import-screen";
import { ItemScreen, ManualScreen } from "./item-screen";
import { SettingsScreen } from "./settings-screen";
import { Empty, Feedback, Loading, PageHeading } from "./shared";

type Tab = "home" | "import" | "items" | "documents" | "settings";
const tabs: { key: Tab; icon: string; label: string }[] = [
  { key: "home", icon: "home", label: "ホーム" },
  { key: "import", icon: "add", label: "取り込む" },
  { key: "items", icon: "calendar", label: "予定" },
  { key: "documents", icon: "folder", label: "資料" },
  { key: "settings", icon: "settings", label: "設定" },
];
let statusRequest: Promise<PublicConfig> | undefined;
function publicStatus() {
  statusRequest ??= api<PublicConfig>("/v1/status").finally(() => {
    statusRequest = undefined;
  });
  return statusRequest;
}

export function SchoolFlow() {
  const unsavedDraft = useRef(false);
  useEffect(() => {
    const listener = (event: Event) => {
      unsavedDraft.current = (event as CustomEvent<boolean>).detail;
    };
    window.addEventListener("schoolflow-draft-change", listener);
    return () =>
      window.removeEventListener("schoolflow-draft-change", listener);
  }, []);
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [household, setHousehold] = useState<Household | null>(null);
  const [consents, setConsents] = useState<Consent[]>([]);
  const [usage, setUsage] = useState<Usage>();
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [documentCursor, setDocumentCursor] = useState<string | null>(null);
  const [itemCursor, setItemCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [tab, setTab] = useState<Tab>("home");
  const [documentId, setDocumentId] = useState<string | null>(null);
  const [selectedItem, setSelectedItem] = useState<Item | null>(null);
  const [manual, setManual] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [offline, setOffline] = useState(false);
  const [offlineSync, setOfflineSync] = useState("");
  const [allowAccountSettings, setAllowAccountSettings] = useState(false);

  const refreshData = useCallback(async (actor: Profile) => {
    const consentResult = asList(await api<Consent[]>("/v1/me/consents"));
    setConsents(consentResult);
    if (!actor.household_id) {
      setHousehold(null);
      setDocuments([]);
      setItems([]);
      setDashboard(null);
      setUsage(undefined);
      return;
    }
    const [home, docs, entries, nextUsage, nextHousehold] = await Promise.all([
      api<Dashboard>("/v1/dashboard"),
      listPage<DocumentRecord>("/v1/documents"),
      listPage<Item>("/v1/items"),
      api<Usage>("/v1/usage"),
      api<Household>("/v1/household"),
    ]);
    setDashboard(home);
    setDocuments(docs.entries);
    setDocumentCursor(docs.cursor);
    setItems(entries.entries);
    setItemCursor(entries.cursor);
    setUsage(nextUsage);
    setHousehold(nextHousehold);
    setOffline(false);
    void cacheConfirmed(
      actor.id,
      entries.entries,
      home.synced_at ?? new Date().toISOString(),
    ).catch(() => undefined);
  }, []);
  const refresh = useCallback(async () => {
    const actor = await api<Profile>("/v1/me");
    setProfile(actor);
    await refreshData(actor);
  }, [refreshData]);
  const endSession = useCallback(async () => {
    await clearCache();
    setProfile(null);
    setHousehold(null);
    setConsents([]);
    setUsage(undefined);
    setItems([]);
    setDocuments([]);
    setDashboard(null);
    setDocumentId(null);
    setSelectedItem(null);
    setManual(false);
    setOffline(false);
    setAllowAccountSettings(false);
  }, []);
  const selectedItemId = selectedItem?.id;
  useEffect(() => {
    if (!selectedItemId || offline) return;
    let current = true;
    void api<Item>(`/v1/items/${selectedItemId}`)
      .then((item) => {
        if (current) setSelectedItem(item);
      })
      .catch((cause) => {
        if (!current) return;
        setError(errorMessage(cause));
        if (
          cause instanceof ApiError &&
          [403, 404, 410].includes(cause.status)
        ) {
          setSelectedItem(null);
          setItems((values) =>
            values.filter((item) => item.id !== selectedItemId),
          );
        }
        if (cause instanceof ApiError && cause.status === 401)
          void endSession();
      });
    return () => {
      current = false;
    };
  }, [selectedItemId, offline, endSession]);
  useEffect(() => {
    let cancelled = false;
    async function initialize() {
      try {
        const status = await publicStatus();
        if (cancelled) return;
        setConfig(status);
        setCsrf(status.csrf_token);
        try {
          await refresh();
        } catch (cause) {
          if (
            !(
              cause instanceof ApiError &&
              [401, 403, 404].includes(cause.status)
            )
          )
            throw cause;
        }
      } catch (cause) {
        if (!cancelled) setError(errorMessage(cause));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void initialize();
    return () => {
      cancelled = true;
    };
  }, [refresh]);
  useEffect(() => {
    const listener = () => {
      void endSession();
      setNotice("セッションが終了しました。再度認証してください。");
    };
    window.addEventListener("schoolflow-session-ended", listener);
    return () =>
      window.removeEventListener("schoolflow-session-ended", listener);
  }, [endSession]);
  useEffect(() => {
    if (!globalThis.BroadcastChannel) return;
    const channel = new BroadcastChannel("schoolflow-session");
    channel.onmessage = (event: MessageEvent) => {
      if (event.data === "ended") void endSession();
    };
    return () => channel.close();
  }, [endSession]);
  useEffect(() => {
    const visible = () => {
      if (!profile || offline || document.visibilityState !== "visible") return;
      void refresh().catch(async (cause) => {
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status))
          await endSession();
        setError(errorMessage(cause));
      });
    };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [profile, offline, refresh, endSession]);
  useEffect(() => {
    const disconnected = async () => {
      setOffline(true);
      if (unsavedDraft.current) {
        setNotice(
          "オフラインです。未保存の編集をこの画面に保持しています。保存・確定は接続が戻ってから行ってください。",
        );
      } else {
        setDocumentId(null);
        setSelectedItem(null);
        setManual(false);
        setTab("items");
      }
      if (profile) {
        const snapshot = await readCache(profile.id);
        setItems(snapshot?.items ?? []);
        setOfflineSync(snapshot?.synced_at ?? "");
      }
    };
    const reconnected = async () => {
      setError("");
      try {
        await refresh();
        setNotice("オンラインで最新の内容を確認しました。");
      } catch (cause) {
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status))
          await endSession();
        setError(errorMessage(cause));
      }
    };
    window.addEventListener("offline", disconnected);
    window.addEventListener("online", reconnected);
    return () => {
      window.removeEventListener("offline", disconnected);
      window.removeEventListener("online", reconnected);
    };
  }, [profile, refresh, endSession]);
  useEffect(() => {
    if (!offline || !profile) return;
    const checkExpiry = async () => {
      const snapshot = await readCache(profile.id);
      if (!snapshot) {
        setItems([]);
        setOfflineSync("");
      }
    };
    const interval = window.setInterval(() => {
      void checkExpiry();
    }, 60_000);
    const expiry = offlineSync
      ? window.setTimeout(
          () => {
            setItems([]);
            setOfflineSync("");
            void clearCache();
          },
          Math.max(
            0,
            Date.parse(offlineSync) + 24 * 60 * 60 * 1000 - Date.now(),
          ),
        )
      : undefined;
    const visible = () => {
      if (document.visibilityState === "visible") void checkExpiry();
    };
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(expiry);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [offline, profile, offlineSync]);
  function navigate(next: Tab) {
    if (
      unsavedDraft.current &&
      !window.confirm("未保存の編集があります。保存せずに移動しますか？")
    )
      return;
    setTab(next);
    setDocumentId(null);
    setSelectedItem(null);
    setManual(false);
    setError("");
    setNotice("");
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  async function loadMore(kind: "items" | "documents") {
    const cursor = kind === "items" ? itemCursor : documentCursor;
    if (!cursor || loadingMore || offline) return;
    setLoadingMore(true);
    try {
      if (kind === "items") {
        const result = await listPage<Item>(
          `/v1/items?cursor=${encodeURIComponent(cursor)}`,
        );
        const merged = [
          ...new Map(
            [...items, ...result.entries].map((item) => [item.id, item]),
          ).values(),
        ];
        setItems(merged);
        setItemCursor(result.cursor);
        if (profile)
          void cacheConfirmed(
            profile.id,
            merged,
            dashboard?.synced_at ?? new Date().toISOString(),
          ).catch(() => undefined);
      } else {
        const result = await listPage<DocumentRecord>(
          `/v1/documents?cursor=${encodeURIComponent(cursor)}`,
        );
        setDocuments((current) => [
          ...new Map(
            [...current, ...result.entries].map((item) => [item.id, item]),
          ).values(),
        ]);
        setDocumentCursor(result.cursor);
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoadingMore(false);
    }
  }
  function openDocument(id: string) {
    setDocumentId(id);
    setManual(false);
    setSelectedItem(null);
    setTab("documents");
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  function openItem(item: Item) {
    setSelectedItem(item);
    setManual(false);
    setDocumentId(null);
    setTab("items");
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  async function logout() {
    await api("/v1/auth/logout", { method: "POST", body: {} });
    await endSession();
    if (globalThis.BroadcastChannel) {
      const channel = new BroadcastChannel("schoolflow-session");
      channel.postMessage("ended");
      channel.close();
    }
    resetClient();
    const status = await api<PublicConfig>("/v1/status");
    setConfig(status);
    setCsrf(status.csrf_token);
  }
  const showManual = () => {
    if (
      unsavedDraft.current &&
      !window.confirm(
        "未保存の編集があります。保存せずに手入力へ移動しますか？",
      )
    )
      return;
    setManual(true);
    setDocumentId(null);
    setSelectedItem(null);
    window.scrollTo({ top: 0, behavior: "instant" });
  };
  const reviewDocuments = documents.filter((document) =>
    [
      "review_required",
      "queued",
      "processing",
      "running",
      "retry_wait",
    ].includes(document.state),
  );
  let content: React.ReactNode;
  if (loading) content = <Loading label="SchoolFlowを準備しています" />;
  else if (!config)
    content = (
      <section className="panel">
        <h1>起動設定を確認してください</h1>
        <Feedback error={error} />
        <p>API・DBの起動と環境変数を確認してから再読み込みしてください。</p>
        <button
          className="button primary"
          onClick={() => window.location.reload()}
        >
          再読み込み
        </button>
      </section>
    );
  else if (!profile)
    content = (
      <AuthScreen
        config={config}
        onAuthenticated={async () => {
          setNotice("");
          await refresh();
        }}
      />
    );
  else if (!profile.household_id && !allowAccountSettings)
    content = (
      <>
        <HouseholdSetup onCreated={refresh} />
        <button
          className="button text"
          onClick={() => {
            setAllowAccountSettings(true);
            setTab("settings");
          }}
        >
          アカウント設定・削除へ
        </button>
      </>
    );
  else if (manual)
    content = (
      <ManualScreen
        onBack={() => navigate("items")}
        onSaved={async (item) => {
          await refresh();
          openItem(item);
        }}
      />
    );
  else if (documentId)
    content = (
      <DocumentScreen
        key={documentId}
        id={documentId}
        config={config}
        analyticsAccepted={consents.some(
          (consent) =>
            consent.purpose === "optional_analytics" && consent.accepted,
        )}
        onBack={() => navigate("documents")}
        onConfirmed={refresh}
        onManual={showManual}
      />
    );
  else if (selectedItem)
    content = (
      <ItemScreen
        key={selectedItem.id}
        item={selectedItem}
        onBack={() => navigate("items")}
        onDeleted={async () => {
          await refresh();
          navigate("items");
          setNotice(
            "確定項目の削除を受け付け、閲覧を停止しました。外部カレンダーのコピーはカレンダー側で削除してください。",
          );
        }}
        onOpenDocument={openDocument}
      />
    );
  else if (tab === "import")
    content = (
      <ImportScreen
        config={config}
        consent={consents.find(
          (consent) => consent.purpose === "ai_processing",
        )}
        usage={usage}
        onConsentChanged={refresh}
        onImported={openDocument}
        onManual={showManual}
      />
    );
  else if (tab === "settings")
    content = (
      <SettingsScreen
        config={config}
        profile={profile}
        household={household}
        consents={consents}
        usage={usage}
        onChanged={refresh}
        onLogout={logout}
        onHouseholdDeleted={async () => {
          await clearCache();
          setAllowAccountSettings(true);
          await refresh();
          setNotice(
            "家庭の削除を受け付け、家庭のデータへのアクセスを停止しました。",
          );
        }}
        onAccountDeleted={async () => {
          await endSession();
          setNotice(
            "アカウント削除を受け付けました。通常データは24時間以内、バックアップ残存は35日以内に消去する運用です。",
          );
          if (globalThis.BroadcastChannel) {
            const channel = new BroadcastChannel("schoolflow-session");
            channel.postMessage("ended");
            channel.close();
          }
        }}
      />
    );
  else if (tab === "documents")
    content = (
      <>
        <PageHeading
          eyebrow="DOCUMENTS"
          title="取り込んだ資料"
          description="あなたの下書きと、家庭に保存した資料です。"
        >
          <button className="button primary" onClick={() => navigate("import")}>
            <Icon name="add" size={18} />
            取り込む
          </button>
        </PageHeading>
        {documents.length ? (
          <div className="document-grid">
            {documents.map((document) => (
              <button
                key={document.id}
                className="document-card panel"
                onClick={() => openDocument(document.id)}
              >
                <div className="document-card-icon">
                  <Icon name="document" size={30} />
                </div>
                <div className="document-card-body">
                  <span className={`status-badge ${document.state}`}>
                    {stateLabels[document.state] ?? document.state}
                  </span>
                  <h2>{document.title}</h2>
                  <p>
                    {document.selected_page_count}ページ ·{" "}
                    {document.visibility === "household"
                      ? "家庭に保存済み"
                      : "あなた専用の下書き"}
                  </p>
                  <span className="field-note">
                    {timeLabel(document.created_at)}
                  </span>
                </div>
                <Icon name="arrow" size={18} />
              </button>
            ))}
          </div>
        ) : (
          <Empty title="資料はまだありません">
            <p>はじめてのお知らせを取り込んでみましょう。</p>
            <button
              className="button primary"
              onClick={() => navigate("import")}
            >
              最初の資料を取り込む
            </button>
          </Empty>
        )}
        {documentCursor && (
          <button
            className="button secondary full load-more"
            disabled={loadingMore}
            onClick={() => void loadMore("documents")}
          >
            {loadingMore ? "読み込み中…" : "次の資料を読み込む"}
          </button>
        )}
      </>
    );
  else if (tab === "items")
    content = (
      <>
        <PageHeading
          eyebrow="CONFIRMED"
          title="確定した予定・対応"
          description="あなたが確認して登録した内容だけを表示します。"
        >
          <button
            className="button secondary"
            disabled={offline}
            onClick={showManual}
          >
            <Icon name="add" size={18} />
            手入力で追加
          </button>
        </PageHeading>
        {offline && (
          <p className="notice">
            オフラインです。
            {offlineSync
              ? `最終同期：${timeLabel(offlineSync)}。利用中セッションで暗号化した、24時間以内の確定一覧を表示しています。`
              : "復号できる保護キャッシュがありません。オンラインで再認証してください。"}{" "}
            保存・出力・外部送信は停止しています。
          </p>
        )}
        {items.length ? (
          <div className="item-list">
            {items.map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                onClick={() => openItem(item)}
                disabled={offline}
              />
            ))}
          </div>
        ) : (
          <Empty title="確定した内容はまだありません">
            <p>資料の候補を確認するか、手入力で追加できます。</p>
            {!offline && (
              <button className="button primary" onClick={showManual}>
                手入力で追加する
              </button>
            )}
          </Empty>
        )}
        {itemCursor && !offline && (
          <button
            className="button secondary full load-more"
            disabled={loadingMore}
            onClick={() => void loadMore("items")}
          >
            {loadingMore ? "読み込み中…" : "次の確定項目を読み込む"}
          </button>
        )}
      </>
    );
  else
    content = (
      <>
        <PageHeading
          eyebrow="YOUR FAMILY, IN FLOW"
          title={`${household?.name ?? "家庭"}の今日`}
          description="お知らせの確認も、次の準備も、ひとつずつ。"
        >
          <button className="button secondary" onClick={showManual}>
            <Icon name="add" size={18} />
            手入力で追加
          </button>
        </PageHeading>
        <div className="home-grid">
          <div className="home-primary">
            <section className="review-summary">
              <div>
                <span className="eyebrow">要確認</span>
                <h2>
                  {dashboard?.review_document_count ?? 0}
                  <small>件の資料</small>
                </h2>
                <p>原文と候補を見比べて、予定を確定しましょう。</p>
              </div>
              <span className="review-illustration">
                <Icon name="document" size={52} />
                <span>
                  <Icon name="check" size={19} />
                </span>
              </span>
            </section>
            {reviewDocuments.length > 0 && (
              <div className="pending-documents">
                {reviewDocuments.map((document) => (
                  <button
                    key={document.id}
                    className="pending-document"
                    onClick={() => openDocument(document.id)}
                  >
                    <span className={`status-dot ${document.state}`} />
                    <div>
                      <strong>{document.title}</strong>
                      <span>
                        {stateLabels[document.state] ?? document.state}
                      </span>
                    </div>
                    <Icon name="arrow" size={18} />
                  </button>
                ))}
              </div>
            )}
            {(
              [
                { key: "today", title: "今日", hint: "今日の予定と対応" },
                { key: "upcoming", title: "7日以内", hint: "少し先の準備も" },
                {
                  key: "overdue",
                  title: "期限超過",
                  hint: "状況を確認してください",
                },
                {
                  key: "undated",
                  title: "日付未定",
                  hint: "日付がわかったら確認",
                },
              ] as const
            ).map((group) => (
              <section className="home-section" key={group.key}>
                <div className="section-header">
                  <h2>
                    {group.title}
                    <span>{dashboard?.[group.key]?.length ?? 0}</span>
                  </h2>
                  <p>{group.hint}</p>
                </div>
                {dashboard?.[group.key]?.length ? (
                  <div className="item-list">
                    {dashboard[group.key].map((item) => (
                      <ItemCard
                        key={item.id}
                        item={item}
                        onClick={() => openItem(item)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="section-empty">登録された内容はありません。</p>
                )}
              </section>
            ))}
          </div>
          <aside className="home-aside">
            <section className="import-prompt">
              <span className="icon-tile">
                <Icon name="upload" size={27} />
              </span>
              <h2>プリント、届きましたか？</h2>
              <p>写真やPDFから、予定・提出物・持ち物の候補を整理します。</p>
              <button
                className="button primary full"
                onClick={() => navigate("import")}
              >
                お知らせを取り込む
                <Icon name="arrow" size={18} />
              </button>
              <p className="field-note">JPEG / PNG / PDF</p>
            </section>
            {usage && (
              <section className="panel compact-usage">
                <p className="eyebrow">検証利用枠</p>
                <h3>
                  あと{" "}
                  {Math.max(
                    0,
                    usage.document_limit -
                      usage.documents_used -
                      usage.documents_reserved,
                  )}
                  <small> 文書</small>
                </h3>
                <div className="usage-meter">
                  <span
                    style={{
                      width: `${Math.min(100, ((usage.documents_used + usage.documents_reserved) / Math.max(1, usage.document_limit)) * 100)}%`,
                    }}
                  />
                </div>
                <p>
                  {usage.documents_used} / {usage.document_limit}文書 ·{" "}
                  {usage.pages_used} / {usage.page_limit}ページ
                </p>
                <p className="field-note">
                  期限：{timeLabel(usage.period_end)}
                </p>
                <button
                  className="button text"
                  onClick={() => navigate("settings")}
                >
                  利用状況を見る →
                </button>
              </section>
            )}
            <p className="privacy-line">
              <Icon name="shield" size={20} />
              あなたが選んで確定するまで、候補は予定へ登録されません。
            </p>
          </aside>
        </div>
        {dashboard?.synced_at && (
          <p className="last-sync">
            最終同期：{timeLabel(dashboard.synced_at)} · Asia/Tokyo
          </p>
        )}
      </>
    );

  return (
    <div className="app">
      <a className="skip-link" href="#main-content">
        本文へ移動
      </a>
      <header className="topbar">
        <a className="brand" href="/" aria-label="SchoolFlow ホーム">
          <span className="brand-mark">
            <Icon name="leaf" size={23} />
          </span>
          <span>
            School<span className="brand-light">Flow</span>
          </span>
        </a>
        {profile?.household_id && (
          <nav className="desktop-nav" aria-label="メインナビゲーション">
            {tabs.map((item) => (
              <button
                key={item.key}
                className={tab === item.key ? "active" : ""}
                disabled={offline && item.key !== "items"}
                onClick={() => navigate(item.key)}
              >
                <Icon name={item.icon} size={18} />
                {item.label}
              </button>
            ))}
          </nav>
        )}
        <div className="header-end">
          <span className="beta-badge">検証版 P0</span>
          {profile && (
            <button
              className="avatar"
              aria-label="アカウント設定"
              onClick={() => {
                setAllowAccountSettings(true);
                navigate("settings");
              }}
            >
              {profile.display_name.slice(0, 1)}
            </button>
          )}
        </div>
      </header>
      {config && config.mode !== "live" && (
        <div className="mode-banner">
          <span className="mode-dot" />
          <strong>ローカル検証モード</strong>
          <span>合成資料のみ · 外部OCR・AIへ送信しません</span>
        </div>
      )}
      <main
        id="main-content"
        className={`main-container ${!profile ? "unauthenticated" : ""}`}
      >
        <Feedback error={config ? error : ""} message={notice} />
        {content}
      </main>
      {profile?.household_id && (
        <nav className="mobile-nav" aria-label="スマートフォンのナビゲーション">
          {tabs.map((item) => (
            <button
              key={item.key}
              className={tab === item.key ? "active" : ""}
              disabled={offline && item.key !== "items"}
              onClick={() => navigate(item.key)}
            >
              <Icon name={item.icon} size={22} />
              <span>{item.label}</span>
            </button>
          ))}
        </nav>
      )}
      <footer className="site-footer">
        <span>SchoolFlow</span>
        <p>学校のお知らせを、家庭の予定に。</p>
        <small>P0 招待制検証版 · 日本時間</small>
      </footer>
    </div>
  );
}

function ItemCard({
  item,
  onClick,
  disabled,
}: {
  item: Item;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button className="item-card" onClick={onClick} disabled={disabled}>
      <span className={`item-type-mark ${item.value.type}`}>
        <Icon
          name={
            item.value.type === "event"
              ? "calendar"
              : item.value.type === "task"
                ? "edit"
                : item.value.type === "material"
                  ? "folder"
                  : "document"
          }
          size={21}
        />
      </span>
      <div className="item-card-body">
        <div>
          <span className={`type-badge ${item.value.type}`}>
            {typeLabels[item.value.type]}
          </span>
          <span className="scope-label">
            {item.value.scope === "household" ? "家庭全体" : "対象未定"}
          </span>
        </div>
        <h3>{item.value.title}</h3>
        <p>{actionDate(item.value)}</p>
      </div>
      <Icon name="arrow" size={17} />
    </button>
  );
}
