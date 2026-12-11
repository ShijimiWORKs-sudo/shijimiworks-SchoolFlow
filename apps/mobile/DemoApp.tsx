import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import Storage from "expo-sqlite/kv-store";
import { randomUUID } from "expo-crypto";
import type { Action } from "../../packages/domain/actions";
import type { CalendarOptions } from "../../packages/domain/calendar";
import { createDemoRepository } from "./src/demo";
import type {
  DemoLoadResult,
  DemoMutationResult,
  DemoState,
} from "./src/demo/types";
import { actionDate, actionLabels, demoError, timeLabel } from "./src/format";
import { getMobileSample, mobileSamples } from "./src/samples";
import { clearDemoShareFiles, shareBundledAsset, shareIcs } from "./src/share";
import { DocumentScreen } from "./src/components/document-screen";
import { ItemScreen, ManualScreen } from "./src/components/item-screen";
import { SamplePages } from "./src/components/sample-pages";
import {
  Button,
  Copy,
  Empty,
  Eyebrow,
  Feedback,
  Heading,
  Panel,
  palette,
  ui,
} from "./src/components/ui";

const repository = createDemoRepository(Storage, {
  id: randomUUID,
  now: () => new Date().toISOString(),
});
type Route = {
  name:
    | "home"
    | "samples"
    | "items"
    | "documents"
    | "settings"
    | "manual"
    | "sample"
    | "document"
    | "item";
  id?: string;
};
const navItems = [
  { name: "home", label: "ホーム", symbol: "⌂" },
  { name: "samples", label: "サンプル", symbol: "＋" },
  { name: "items", label: "予定", symbol: "✓" },
  { name: "documents", label: "資料", symbol: "▤" },
  { name: "settings", label: "設定", symbol: "⚙" },
] as const;

export default function App() {
  return (
    <SafeAreaProvider>
      <SchoolFlowMobile />
    </SafeAreaProvider>
  );
}

function SchoolFlowMobile() {
  const [state, setState] = useState<DemoState | null>(null);
  const [loadFailure, setLoadFailure] = useState<Exclude<
    DemoLoadResult,
    { status: "ready" }
  > | null>(null);
  const [loading, setLoading] = useState(true);
  const [entered, setEntered] = useState(false);
  const [stack, setStack] = useState<Route[]>([{ name: "home" }]);
  const [busy, setBusy] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const dirtyRef = useRef(false);
  const busyRef = useRef(false);
  const stateEpoch = useRef(0);
  const loadSequence = useRef(0);
  const operationKeys = useRef(new Map<string, string>());
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const route = stack[stack.length - 1]!;
  const onDirty = useCallback((dirty: boolean) => {
    dirtyRef.current = dirty;
  }, []);
  const reload = useCallback(async (initial = false) => {
    if (busyRef.current) return false;
    const epoch = stateEpoch.current;
    const sequence = ++loadSequence.current;
    if (initial) setLoading(true);
    try {
      const result = await repository.load();
      if (
        epoch !== stateEpoch.current ||
        sequence !== loadSequence.current ||
        busyRef.current
      )
        return false;
      if (result.status === "ready") {
        setState(result.state);
        setLoadFailure(null);
        if (result.state.documents.length || result.state.items.length)
          setEntered(true);
        if (result.migrated)
          setNotice("この端末のデモ保存形式を更新し、内容を引き継ぎました。");
        return true;
      } else {
        setLoadFailure(result);
        return false;
      }
    } catch (cause) {
      setError(demoError(cause));
      return false;
    } finally {
      if (initial) setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload(true);
  }, [reload]);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") void reload();
    });
    const shown = Keyboard.addListener("keyboardDidShow", () =>
      setKeyboardOpen(true),
    );
    const hidden = Keyboard.addListener("keyboardDidHide", () =>
      setKeyboardOpen(false),
    );
    return () => {
      subscription.remove();
      shown.remove();
      hidden.remove();
    };
  }, [reload]);
  const changeRoute = useCallback((next: Route, replace = false) => {
    Keyboard.dismiss();
    dirtyRef.current = false;
    setError("");
    setNotice("");
    setStack((current) => (replace ? [next] : [...current, next]));
    scroll.current?.scrollTo({ y: 0, animated: false });
  }, []);
  const navigate = useCallback(
    (next: Route, replace = false) => {
      if (busyRef.current) return;
      if (dirtyRef.current)
        Alert.alert(
          "未保存の編集があります",
          "下書きを保存せずに移動しますか？この画面の未保存内容は失われます。",
          [
            { text: "編集を続ける", style: "cancel" },
            {
              text: "保存せず移動",
              style: "destructive",
              onPress: () => changeRoute(next, replace),
            },
          ],
        );
      else changeRoute(next, replace);
    },
    [changeRoute],
  );
  const back = useCallback(() => {
    if (busyRef.current) return true;
    if (keyboardOpen) {
      Keyboard.dismiss();
      return true;
    }
    if (stack.length === 1 && route.name === "home") return false;
    const perform = () => {
      Keyboard.dismiss();
      dirtyRef.current = false;
      setError("");
      setNotice("");
      setStack((current) =>
        current.length > 1 ? current.slice(0, -1) : [{ name: "home" }],
      );
    };
    if (dirtyRef.current)
      Alert.alert(
        "未保存の編集があります",
        "保存せずに前の画面へ戻りますか？",
        [
          { text: "編集を続ける", style: "cancel" },
          { text: "保存せず戻る", style: "destructive", onPress: perform },
        ],
      );
    else perform();
    return true;
  }, [route.name, stack.length, keyboardOpen]);
  useEffect(() => {
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      back,
    );
    return () => subscription.remove();
  }, [back]);

  async function execute(
    key: string,
    action: (operationId: string) => Promise<DemoMutationResult>,
    message: string,
    after?: (result: DemoMutationResult) => void,
  ): Promise<boolean> {
    if (busyRef.current) return false;
    stateEpoch.current++;
    busyRef.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    Keyboard.dismiss();
    const operationId = operationKeys.current.get(key) ?? randomUUID();
    operationKeys.current.set(key, operationId);
    try {
      const result = await action(operationId);
      setState(result.state);
      setLoadFailure(null);
      operationKeys.current.delete(key);
      after?.(result);
      setNotice(message);
      return true;
    } catch (cause) {
      setError(demoError(cause));
      scroll.current?.scrollTo({ y: 0, animated: true });
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  function confirmDelete(title: string, message: string, action: () => void) {
    if (busyRef.current) return;
    Alert.alert(title, message, [
      { text: "やめる", style: "cancel" },
      { text: "削除する", style: "destructive", onPress: action },
    ]);
  }
  function resetDemo() {
    confirmDelete(
      "この端末のデモを初期化",
      "この端末で保存したデモ資料・下書き・確定項目をすべて削除します。元に戻せません。ほかの端末やP0の家庭データには影響しません。",
      () => {
        void execute(
          "reset",
          () => repository.reset({ confirmed: true }),
          "この端末のデモを初期化しました。",
          () => {
            changeRoute({ name: "home" }, true);
            setEntered(false);
            try {
              clearDemoShareFiles();
            } catch {
              setError(
                "デモの保存データは初期化しましたが、一時共有ファイルを削除できませんでした。アプリを開き直して初期化を再試行してください。",
              );
            }
          },
        );
      },
    );
  }
  async function shareSample(sampleId: string) {
    const sample = getMobileSample(sampleId);
    if (!sample || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await shareBundledAsset(
        sample.originalAsset,
        sample.mimeType,
      );
      setNotice(
        result === "unavailable"
          ? "この端末では共有画面を開けません。同梱ページはこの画面で確認できます。"
          : "同梱資料をOSの共有画面へ渡しました。保存先は共有先で確認してください。",
      );
    } catch (cause) {
      setError(demoError(cause));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function exportCalendar(itemId: string, options: CalendarOptions) {
    if (busyRef.current) return false;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await repository.exportIcs(itemId, options);
      const outcome = await shareIcs(result.icsText);
      setNotice(
        outcome === "unavailable"
          ? "この端末では共有画面を開けませんでした。カレンダーには保存されていません。"
          : "ICSをOSの共有画面へ渡しました。カレンダーへの取込・保存は、カレンダー側で確認してください。",
      );
      scroll.current?.scrollTo({ y: 0, animated: true });
      return outcome !== "unavailable";
    } catch (cause) {
      setError(demoError(cause));
      scroll.current?.scrollTo({ y: 0, animated: true });
      return false;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  const openItem = (id: string) => navigate({ name: "item", id });
  const itemCards = (items: DemoState["items"]) =>
    items.map((item) => (
      <Pressable
        key={item.id}
        testID="confirmed-item-card"
        accessibilityRole="button"
        accessibilityLabel={`${item.value.title}、${actionDate(item.value)}、詳細を開く`}
        disabled={busy}
        onPress={() => openItem(item.id)}
        style={({ pressed }) => [styles.listCard, pressed && ui.pressed]}
      >
        <Copy style={ui.badge}>{actionLabels[item.value.type]}</Copy>
        <Heading level={3}>{item.value.title}</Heading>
        <Copy style={ui.muted}>{actionDate(item.value)}</Copy>
        <Copy style={ui.note}>詳細を見る →</Copy>
      </Pressable>
    ));
  const documentCards = (documents: DemoState["documents"]) =>
    documents.map((document) => (
      <Pressable
        key={document.id}
        accessibilityRole="button"
        accessibilityLabel={`${document.title}のデモ資料を開く`}
        disabled={busy}
        onPress={() => navigate({ name: "document", id: document.id })}
        style={({ pressed }) => [styles.listCard, pressed && ui.pressed]}
      >
        <Copy style={ui.badge}>
          {document.format} ·{" "}
          {document.originalState === "deleted"
            ? "原本参照削除済み"
            : `未確定 ${document.candidates.filter((candidate) => !candidate.confirmedItemId).length}件`}
        </Copy>
        <Heading level={3}>{document.title}</Heading>
        <Copy style={ui.note}>
          {timeLabel(document.createdAt)} · {document.pages.length}ページ
        </Copy>
      </Pressable>
    ));

  let content;
  if (loading)
    content = (
      <Panel>
        <ActivityIndicator size="large" color={palette.green} />
        <Copy style={{ marginTop: 16, textAlign: "center" }}>
          端末内のデモを読み込んでいます
        </Copy>
      </Panel>
    );
  else if (loadFailure || !state)
    content = (
      <Panel>
        <Heading>保存データを確認できません</Heading>
        <Copy>
          {loadFailure?.message ?? "端末内の保存領域を開けませんでした。"}
        </Copy>
        <Copy style={ui.note}>
          保存済みの元データは自動で消していません。読み直しても解決しない場合だけ初期化してください。
        </Copy>
        <Button
          disabled={busy}
          onPress={() => {
            void reload(true);
          }}
        >
          読込を再試行
        </Button>
        <Button tone="text" disabled={busy} onPress={resetDemo}>
          この端末のデモを初期化
        </Button>
      </Panel>
    );
  else if (!entered)
    content = (
      <>
        <Eyebrow>YOUR FAMILY, A LITTLE LIGHTER</Eyebrow>
        <Heading>学校のお知らせを、{"\n"}今日できることに。</Heading>
        <Copy style={styles.lead}>
          原文を見ながら、予定と準備をひとつずつ。まずは架空のお知らせで試してみませんか。
        </Copy>
        <View style={styles.welcomeCard}>
          <Copy style={styles.paperLabel}>架空小学校 · お知らせ</Copy>
          <Heading level={2}>遠足の準備をしましょう</Heading>
          <View style={styles.welcomeLine} />
          <View style={[styles.welcomeLine, { width: "70%" }]} />
          <View style={styles.previewTask}>
            <Copy style={ui.badge}>確認用の例</Copy>
            <Copy style={{ fontWeight: "700" }}>参加票を提出</Copy>
            <Copy style={ui.note}>原文を確認 → 訂正 → 自分で確定</Copy>
          </View>
        </View>
        <Button
          testID="welcome-start"
          onPress={() => {
            setEntered(true);
            changeRoute({ name: "samples" }, true);
          }}
        >
          サンプルで試す
        </Button>
        <Button
          tone="text"
          onPress={() => {
            setEntered(true);
            changeRoute({ name: "settings" }, true);
          }}
        >
          この確認版について
        </Button>
        <Copy style={ui.note}>
          メール認証・PC・インターネット接続は不要です。保存内容はこの端末だけに残り、iPhoneとAndroidの間では同期しません。
        </Copy>
      </>
    );
  else if (route.name === "home") {
    const pending = state.documents.filter(
      (document) =>
        document.originalState === "available" &&
        document.candidates.some((candidate) => !candidate.confirmedItemId),
    );
    content = (
      <>
        <Eyebrow>SCHOOLFLOW / DEVICE DEMO</Eyebrow>
        <Heading>わが家の準備を、{"\n"}ひとつずつ。</Heading>
        <Copy style={styles.lead}>
          この端末で保存したデモです。日付は同梱資料の表記を使用しています。
        </Copy>
        <View style={styles.stats}>
          <View style={styles.stat}>
            <Copy style={styles.statNumber}>{state.items.length}</Copy>
            <Copy>確定した項目</Copy>
          </View>
          <View style={styles.stat}>
            <Copy style={styles.statNumber}>{pending.length}</Copy>
            <Copy>確認待ちの資料</Copy>
          </View>
        </View>
        <Button onPress={() => navigate({ name: "samples" }, true)}>
          同梱サンプルを開く
        </Button>
        <Button
          testID="manual-add"
          tone="secondary"
          onPress={() => navigate({ name: "manual" })}
        >
          テスト用に手入力する
        </Button>
        <View style={styles.section}>
          <Heading level={2}>確認待ち</Heading>
          {pending.length ? (
            documentCards(pending.slice(0, 3))
          ) : (
            <Empty title="まだ確認待ちの資料はありません">
              サンプルを選ぶと、原文と確認用候補を体験できます。
            </Empty>
          )}
        </View>
        <View style={styles.section}>
          <Heading level={2}>最近確定した項目</Heading>
          {state.items.length ? (
            itemCards(state.items.slice(-4).reverse())
          ) : (
            <Empty title="まだ登録されていません">
              候補を確認して選択確定すると、この一覧へ表示します。
            </Empty>
          )}
        </View>
      </>
    );
  } else if (route.name === "samples")
    content = (
      <>
        <Eyebrow>BUNDLED SAMPLES</Eyebrow>
        <Heading>同梱サンプル</Heading>
        <Copy style={styles.lead}>
          すべて架空の資料です。画像とPDFの違いを、端末だけで試せます。
        </Copy>
        {mobileSamples.map((sample) => (
          <Pressable
            testID={`sample-${sample.format.toLowerCase()}`}
            key={sample.id}
            accessibilityRole="button"
            accessibilityLabel={`${sample.title}、${sample.format}、${sample.pages.length}ページを開く`}
            onPress={() => navigate({ name: "sample", id: sample.id })}
            style={({ pressed }) => [styles.sampleCard, pressed && ui.pressed]}
          >
            <View style={styles.formatIcon}>
              <Copy style={{ color: palette.green, fontWeight: "700" }}>
                {sample.format}
              </Copy>
            </View>
            <View style={{ flex: 1 }}>
              <Heading level={3}>{sample.title}</Heading>
              <Copy style={ui.muted}>
                {sample.pages.length}ページ · 同梱原文と確認用候補
              </Copy>
              <Copy style={ui.note}>内容を見る →</Copy>
            </View>
          </Pressable>
        ))}
        <Copy style={ui.note}>
          撮影・写真やファイルの選択・共有受信は提供していません。実際の学校資料は入力できません。
        </Copy>
      </>
    );
  else if (route.name === "sample") {
    const sample = getMobileSample(route.id ?? "");
    const existing = state.documents.find(
      (document) =>
        document.sampleId === sample?.id &&
        document.originalState === "available",
    );
    content = !sample ? (
      <Empty title="サンプルが見つかりません">
        一覧から選び直してください。
      </Empty>
    ) : (
      <>
        <Copy style={ui.badge}>{sample.format} · 合成サンプル</Copy>
        <Heading>{sample.title}</Heading>
        <Copy style={styles.lead}>
          同梱済みの原文と候補を使います。OCRやAIへの送信・解析は行いません。
        </Copy>
        {existing && (
          <Button
            tone="secondary"
            disabled={busy}
            onPress={() => navigate({ name: "document", id: existing.id })}
          >
            前回のデモ資料を開く
          </Button>
        )}
        <Button
          testID="sample-use"
          disabled={busy}
          onPress={() => {
            void execute(
              `import:${sample.id}`,
              (operationId) => repository.importSample(sample, operationId),
              "同梱の確認用候補を端末に保存しました。内容を確認してから確定してください。",
              (result) =>
                changeRoute({ name: "document", id: result.documentId }),
            );
          }}
        >
          {existing ? "このサンプルを新しく試す" : "このサンプルで候補を確認"}
        </Button>
        <Button
          testID="sample-share"
          tone="text"
          disabled={busy}
          onPress={() => {
            void shareSample(sample.id);
          }}
        >
          元の{sample.format}を共有・別アプリで開く
        </Button>
        <View style={styles.section}>
          <SamplePages sample={sample} />
        </View>
      </>
    );
  } else if (route.name === "documents")
    content = (
      <>
        <Eyebrow>DOCUMENTS</Eyebrow>
        <Heading>デモ資料</Heading>
        <Copy style={styles.lead}>
          この端末で開いたサンプルと保存した下書きです。
        </Copy>
        {state.documents.length ? (
          documentCards([...state.documents].reverse())
        ) : (
          <Empty title="まだ資料はありません">
            「サンプル」から同梱資料を選んでください。
          </Empty>
        )}
        <Button
          tone="secondary"
          onPress={() => navigate({ name: "samples" }, true)}
        >
          同梱サンプルを選ぶ
        </Button>
      </>
    );
  else if (route.name === "document") {
    const document = state.documents.find((entry) => entry.id === route.id);
    content = !document ? (
      <Empty title="この資料は削除済みです">
        資料一覧からほかのデモ資料を開いてください。
      </Empty>
    ) : (
      <DocumentScreen
        key={document.id}
        document={document}
        busy={busy}
        onDirty={onDirty}
        onSave={(candidate, value) =>
          execute(
            `draft:${candidate.id}:${candidate.version}:${JSON.stringify(value)}`,
            (operationId) =>
              repository.updateCandidate(
                document.id,
                candidate.id,
                value,
                candidate.version,
                operationId,
              ),
            "下書きを端末に保存しました。確定一覧にはまだ入りません。",
          )
        }
        onConfirm={(selections) =>
          execute(
            `confirm:${document.id}:${JSON.stringify(selections)}`,
            (operationId) =>
              repository.confirm(
                document.id,
                selections,
                document.version,
                operationId,
              ),
            `${selections.length}件をこの端末のデモ一覧へ確定しました。`,
          )
        }
        onManual={() => navigate({ name: "manual" })}
        onShareOriginal={() => {
          void shareSample(document.sampleId);
        }}
        onDelete={(mode) =>
          confirmDelete(
            mode === "original" ? "原本参照だけを削除" : "資料と関連項目を削除",
            mode === "original"
              ? "このデモ資料の原本参照と未確定候補・下書きを削除します。確定項目と最小根拠は残ります。アプリ同梱のサンプルファイルは残ります。"
              : "このデモ資料と、その資料から確定した項目を削除します。元に戻せません。外部へ共有したコピーは対象外です。",
            () => {
              void execute(
                `delete-document:${document.id}:${mode}`,
                (operationId) =>
                  repository.deleteDocument(document.id, mode, operationId),
                "この端末のデモデータを削除しました。",
                () => changeRoute({ name: "documents" }, true),
              );
            },
          )
        }
      />
    );
  } else if (route.name === "items")
    content = (
      <>
        <Eyebrow>CONFIRMED</Eyebrow>
        <Heading>確定した予定・対応</Heading>
        <Copy style={styles.lead}>本人が確定した項目だけを表示します。</Copy>
        <Button
          testID="manual-add"
          tone="secondary"
          onPress={() => navigate({ name: "manual" })}
        >
          テスト用に手入力する
        </Button>
        <View style={styles.section}>
          {state.items.length ? (
            itemCards(
              [...state.items].sort((a, b) =>
                String(
                  a.value.start_date ?? a.value.due_date ?? "9999",
                ).localeCompare(
                  String(b.value.start_date ?? b.value.due_date ?? "9999"),
                ),
              ),
            )
          ) : (
            <Empty title="まだ確定項目はありません">
              同梱サンプルから候補を選択・確定するか、架空の内容を手入力してください。
            </Empty>
          )}
        </View>
      </>
    );
  else if (route.name === "item") {
    const item = state.items.find((entry) => entry.id === route.id);
    content = !item ? (
      <Empty title="この項目は削除済みです">
        確定一覧へ戻って最新の内容を確認してください。
      </Empty>
    ) : (
      <ItemScreen
        key={item.id}
        item={item}
        busy={busy}
        onDocument={(id) => navigate({ name: "document", id })}
        onExport={(options) => exportCalendar(item.id, options)}
        onDelete={() =>
          confirmDelete(
            "この確定項目を削除",
            "この端末のデモ項目を削除します。元に戻せません。カレンダーなどへ共有したコピーは、共有先で削除してください。",
            () => {
              void execute(
                `delete-item:${item.id}`,
                (operationId) => repository.deleteItem(item.id, operationId),
                "デモ項目を削除しました。",
                () => changeRoute({ name: "items" }, true),
              );
            },
          )
        }
      />
    );
  } else if (route.name === "manual")
    content = (
      <ManualScreen
        busy={busy}
        onDirty={onDirty}
        onSave={(value: Action) =>
          execute(
            `manual:${JSON.stringify(value)}`,
            (operationId) => repository.createManual(value, operationId),
            "手入力した内容をこの端末に保存しました。",
            (result) => changeRoute({ name: "item", id: result.itemIds?.[0] }),
          )
        }
      />
    );
  else
    content = (
      <>
        <Eyebrow>SETTINGS</Eyebrow>
        <Heading>設定とこの確認版</Heading>
        <Panel>
          <Heading level={2}>端末内のデモ</Heading>
          <Copy>
            合成サンプル専用・クラウド未接続です。実際の学校資料は解析できません。
          </Copy>
          <View style={ui.divider} />
          <Copy>保存した資料：{state.documents.length}件</Copy>
          <Copy>確定項目：{state.items.length}件</Copy>
          <Copy style={ui.note}>最終保存：{timeLabel(state.updatedAt)}</Copy>
          <Copy style={ui.note}>
            アプリを終了しても保存内容は残ります。iPhoneとAndroidの間で自動同期しません。アプリの削除・端末のデータ消去では失われる場合があります。
          </Copy>
          <Button
            tone="secondary"
            disabled={busy}
            onPress={() => {
              void reload().then((loaded) => {
                if (loaded) setNotice("端末内の保存データを読み直しました。");
              });
            }}
          >
            端末内データを読み直す
          </Button>
        </Panel>
        <Panel>
          <Heading level={2}>確認できること</Heading>
          <Copy>
            同梱原文の参照、候補の訂正・選択確定、端末内保存と再起動、テスト手入力、削除、ICS共有を確認できます。
          </Copy>
          <Copy style={ui.note}>
            家族共有・複数児童・担当・通知・課金・共有受信・実OCR／AI・本番クラウド接続は後続です。今回をP1全体の完成とは扱いません。
          </Copy>
        </Panel>
        <Panel>
          <Heading level={2}>カレンダーへの受渡し</Heading>
          <Copy>
            共有画面を開いても、保存成功とは限りません。取込と保存はカレンダー側で確認してください。再取込で重複する場合があります。
          </Copy>
          <Copy style={ui.note}>
            デモの変更・削除は、共有済みカレンダーへ自動反映されません。
          </Copy>
        </Panel>
        <Panel>
          <Heading level={2}>デモデータを初期化</Heading>
          <Copy>
            この端末のデモ資料・下書き・確定項目だけを削除します。P0の通常家庭や、別の端末のデータには触れません。
          </Copy>
          <Button
            testID="demo-reset"
            tone="danger"
            disabled={busy}
            onPress={resetDemo}
          >
            この端末のデモを初期化
          </Button>
        </Panel>
      </>
    );

  return (
    <SafeAreaView style={styles.safe} edges={["top", "bottom"]}>
      <StatusBar barStyle="dark-content" />
      <View style={styles.header}>
        <View style={styles.brandMark}>
          <Copy style={styles.brandLetter}>S</Copy>
        </View>
        <Copy style={styles.brand}>SchoolFlow</Copy>
        <Copy style={styles.previewBadge}>モバイル確認版</Copy>
      </View>
      <View style={styles.modeBanner}>
        <Copy style={styles.modeText}>合成サンプル専用 · クラウド未接続</Copy>
        <Copy style={styles.modeSubtext}>
          実際の学校資料はまだ解析できません
        </Copy>
      </View>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <ScrollView
          ref={scroll}
          key={`${route.name}:${route.id ?? ""}:${entered}`}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={
            Platform.OS === "ios" ? "interactive" : "on-drag"
          }
        >
          {entered && stack.length > 1 && (
            <Button tone="text" disabled={busy} onPress={back}>
              ← 前の画面へ戻る
            </Button>
          )}
          <Feedback error={error} message={notice} />
          {busy && (
            <View style={[ui.row, { marginBottom: 14 }]}>
              <ActivityIndicator color={palette.green} />
              <Copy accessibilityLiveRegion="polite">
                端末で処理しています…
              </Copy>
            </View>
          )}
          {content}
          <Copy style={styles.footer}>
            SchoolFlow · この端末だけの確認用デモ
          </Copy>
        </ScrollView>
      </KeyboardAvoidingView>
      {entered && !loadFailure && !keyboardOpen && (
        <View style={styles.navigation} accessibilityRole="tablist">
          {navItems.map((item) => (
            <Pressable
              testID={`${item.name}-tab`}
              key={item.name}
              accessibilityRole="tab"
              accessibilityLabel={item.label}
              accessibilityState={{
                selected: route.name === item.name,
                disabled: busy,
              }}
              disabled={busy}
              onPress={() => navigate({ name: item.name }, true)}
              style={[
                styles.navButton,
                route.name === item.name && styles.navActive,
              ]}
            >
              <Copy
                style={[
                  styles.navSymbol,
                  route.name === item.name && { color: palette.green },
                ]}
              >
                {item.symbol}
              </Copy>
              <Copy
                style={[
                  styles.navText,
                  route.name === item.name && {
                    color: palette.green,
                    fontWeight: "700",
                  },
                ]}
              >
                {item.label}
              </Copy>
            </Pressable>
          ))}
        </View>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: palette.background },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingHorizontal: 18,
    paddingVertical: 11,
    backgroundColor: "#FFFEFB",
    borderBottomWidth: 1,
    borderBottomColor: palette.border,
    flexWrap: "wrap",
  },
  brandMark: {
    width: 31,
    height: 31,
    borderRadius: 10,
    backgroundColor: palette.green,
    justifyContent: "center",
    alignItems: "center",
  },
  brandLetter: {
    color: "#FFF",
    fontFamily: Platform.OS === "ios" ? "Georgia" : "serif",
    fontSize: 25,
    lineHeight: 29,
    fontWeight: "700",
  },
  brand: {
    fontFamily: Platform.OS === "ios" ? "Georgia" : "serif",
    fontSize: 23,
    lineHeight: 31,
    fontWeight: "700",
    color: palette.ink,
  },
  previewBadge: {
    fontSize: 10,
    lineHeight: 17,
    backgroundColor: "#F0EEDF",
    borderRadius: 5,
    paddingHorizontal: 7,
    paddingVertical: 3,
    marginLeft: "auto",
    color: "#796A42",
  },
  modeBanner: {
    backgroundColor: "#F0EDDA",
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderBottomWidth: 1,
    borderBottomColor: "#E4DCB6",
  },
  modeText: {
    fontSize: 12,
    lineHeight: 19,
    color: "#775F2C",
    fontWeight: "700",
    textAlign: "center",
  },
  modeSubtext: {
    fontSize: 11,
    lineHeight: 18,
    color: "#775F2C",
    textAlign: "center",
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 27,
    paddingBottom: 30,
    flexGrow: 1,
    maxWidth: 680,
    width: "100%",
    alignSelf: "center",
  },
  lead: {
    fontSize: 15,
    lineHeight: 25,
    color: palette.muted,
    marginBottom: 20,
  },
  welcomeCard: {
    marginTop: 14,
    marginBottom: 22,
    padding: 24,
    backgroundColor: "#FFF",
    borderRadius: 19,
    borderWidth: 1,
    borderColor: palette.border,
  },
  paperLabel: {
    fontSize: 12,
    lineHeight: 20,
    color: palette.muted,
    marginBottom: 15,
  },
  welcomeLine: {
    height: 5,
    width: "91%",
    backgroundColor: "#E7EBDD",
    borderRadius: 3,
    marginTop: 10,
  },
  previewTask: {
    backgroundColor: palette.light,
    padding: 17,
    borderRadius: 13,
    marginTop: 22,
  },
  stats: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginBottom: 12 },
  stat: {
    flex: 1,
    minWidth: 120,
    padding: 18,
    borderRadius: 16,
    backgroundColor: "#E7EEDF",
  },
  statNumber: {
    fontSize: 32,
    lineHeight: 41,
    fontWeight: "700",
    color: palette.green,
    marginBottom: 5,
  },
  section: { marginTop: 27 },
  listCard: {
    padding: 18,
    marginBottom: 12,
    borderRadius: 15,
    borderWidth: 1,
    borderColor: palette.border,
    backgroundColor: "#FFF",
  },
  sampleCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 14,
    backgroundColor: "#FFF",
    borderWidth: 1,
    borderColor: palette.border,
    padding: 18,
    borderRadius: 16,
    marginBottom: 15,
  },
  formatIcon: {
    minWidth: 57,
    minHeight: 60,
    borderRadius: 12,
    backgroundColor: palette.light,
    padding: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  footer: {
    textAlign: "center",
    color: palette.muted,
    fontSize: 11,
    lineHeight: 19,
    marginTop: 35,
    marginBottom: 10,
  },
  navigation: {
    flexDirection: "row",
    alignItems: "stretch",
    backgroundColor: "#FFFEFB",
    borderTopWidth: 1,
    borderTopColor: palette.border,
    paddingVertical: 6,
    paddingHorizontal: 5,
  },
  navButton: {
    flex: 1,
    minHeight: 58,
    paddingVertical: 5,
    paddingHorizontal: 2,
    borderRadius: 10,
    justifyContent: "center",
    alignItems: "center",
  },
  navActive: { backgroundColor: palette.light },
  navSymbol: { fontSize: 21, lineHeight: 27, color: "#78917A" },
  navText: {
    fontSize: 11,
    lineHeight: 17,
    textAlign: "center",
    color: palette.muted,
  },
});
