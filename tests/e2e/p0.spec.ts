import { test, expect, type Page } from "@playwright/test";

async function signIn(page: Page) {
  await page.goto("/");
  await expect(
    page.getByText("ローカル検証モード", { exact: true }),
  ).toBeVisible();
  const terms = page.getByRole("checkbox", {
    name: "利用とプライバシーの説明（v1.0）を確認し、同意します。",
  });
  await terms.focus();
  await expect(terms).toBeFocused();
  await terms.press("Space");
  await expect(terms).toBeChecked();
  await page
    .getByRole("button", { name: "検証アカウントAで入る", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: /家庭のスペースを作る|の今日/ }),
  ).toBeVisible();
  if (
    await page
      .getByRole("heading", { name: "家庭のスペースを作る" })
      .isVisible()
  ) {
    await page
      .getByRole("textbox", { name: "家庭名" })
      .fill("合成資料の検証家庭");
    await page
      .getByRole("button", { name: "家庭を作成する", exact: true })
      .click();
  }
  await expect(page.getByRole("heading", { name: /の今日/ })).toBeVisible();
}

async function expectNoOverflow(page: Page) {
  const dimension = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
  }));
  expect(dimension.scroll).toBeLessThanOrEqual(dimension.viewport + 1);
}

test("Windows Chromium: mobile widths 320/390/430 and desktop authenticate, manual-add, and navigate", async ({
  page,
  context,
}) => {
  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "SchoolFlowをはじめる" }),
    ).toBeVisible();
    await expectNoOverflow(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  for (const width of [320, 390, 430, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoOverflow(page);
  }
  await page.setViewportSize({ width: 320, height: 844 });
  await page.getByRole("button", { name: "手入力で追加", exact: true }).click();
  const title = `合成手入力 ${Date.now()}`;
  await page.getByRole("textbox", { name: "タイトル" }).fill(title);
  await page.getByLabel("期限日").fill("2026-12-18");
  await expectNoOverflow(page);
  let submittedWhileOffline = 0;
  const monitor = (request: import("@playwright/test").Request) => {
    if (
      new URL(request.url()).pathname === "/v1/items" &&
      request.method() === "POST"
    )
      submittedWhileOffline++;
  };
  page.on("request", monitor);
  await context.setOffline(true);
  await expect(page.getByText(/未保存の編集をこの画面に保持/)).toBeVisible();
  await page.getByRole("button", { name: "内容を確認して追加" }).click();
  await expect(page.getByRole("textbox", { name: "タイトル" })).toHaveValue(
    title,
  );
  expect(submittedWhileOffline).toBe(0);
  page.off("request", monitor);
  await context.setOffline(false);
  await expect(
    page.getByText("オンラインで最新の内容を確認しました。", { exact: true }),
  ).toBeVisible();
  const creation = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/v1/items" &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "内容を確認して追加" }).click();
  const created = (await (await creation).json()).data as {
    retention_until: string;
  };
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(
    page.getByText("2026年12月18日（金） · 時刻未設定", { exact: true }),
  ).toBeVisible();
  await expectNoOverflow(page);
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("schoolflow-confirmed-cache", 1);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const stored = await new Promise<
          { ciphertext?: unknown; iv?: unknown } | undefined
        >((resolve, reject) => {
          const request = db
            .transaction("snapshots")
            .objectStore("snapshots")
            .get("confirmed");
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        db.close();
        return (
          stored?.ciphertext instanceof ArrayBuffer &&
          stored?.iv instanceof Uint8Array &&
          !Object.keys(stored).some((key) => /items|title|key/.test(key))
        );
      }),
    )
    .toBeTruthy();
  await context.setOffline(true);
  await expect(page.getByText(/24時間以内の確定一覧を表示/)).toBeVisible();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await expect(
    page.getByRole("button", { name: new RegExp(title) }),
  ).toBeDisabled();
  await context.setOffline(false);
  await expect(
    page.getByText("オンラインで最新の内容を確認しました。", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: new RegExp(title) }).click();
  await page.getByRole("button", { name: "ICSの内容を確認する" }).click();
  await page
    .getByRole("checkbox", { name: /内容と日時を確認しました/ })
    .check();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "ICSファイルを受け取る" }).click();
  expect((await download).suggestedFilename()).toBe("schoolflow.ics");
  await expect(
    page.getByText(/カレンダーへの取込と保存は、カレンダー側で確認/),
  ).toBeVisible();
  const expires = Date.parse(created.retention_until);
  expect(Number.isFinite(expires)).toBeTruthy();
  await page.clock.setFixedTime(new Date(expires - 31 * 24 * 60 * 60 * 1000));
  await page.getByRole("button", { name: "予定", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(title) }).click();
  await expect(
    page.getByRole("heading", {
      name: "保存期限が近づいています",
      exact: true,
    }),
  ).toHaveCount(0);
  await page.clock.setFixedTime(new Date(expires - 30 * 24 * 60 * 60 * 1000));
  await page.getByRole("button", { name: "予定", exact: true }).click();
  await page.getByRole("button", { name: new RegExp(title) }).click();
  await expect(
    page.getByRole("heading", {
      name: "保存期限が近づいています",
      exact: true,
    }),
  ).toBeVisible();
  const textDownload = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "確定内容をテキストで受け取る", exact: true })
    .click();
  const textFile = await textDownload;
  expect(textFile.suggestedFilename()).toBe("schoolflow-item.txt");
  const stream = await textFile.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const exported = Buffer.concat(chunks).toString("utf8");
  expect(exported).toContain(title);
  expect(exported).toContain("2026年12月18日（金）");
  await page.clock.setFixedTime(new Date());
  await page
    .getByRole("button", { name: "確定項目を削除", exact: true })
    .click();
  await page
    .getByRole("checkbox", {
      name: "削除の範囲と、元に戻せないことを確認しました。",
    })
    .check();
  await page.getByRole("button", { name: "確認した内容を削除する" }).click();
  await expect(
    page.getByRole("heading", { name: "確定した予定・対応" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: title })).toHaveCount(0);
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "SchoolFlowをはじめる", exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(async () => {
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const request = indexedDB.open("schoolflow-confirmed-cache", 1);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const count = await new Promise<number>((resolve, reject) => {
          const request = db
            .transaction("snapshots")
            .objectStore("snapshots")
            .count();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        db.close();
        return count;
      }),
    )
    .toBe(0);
});

test("synthetic PNG: correction, confirmation, reanalysis and original deletion preserve confirmed item", async ({
  page,
}) => {
  await signIn(page);
  await page
    .getByRole("button", { name: "お知らせを取り込む", exact: true })
    .click();
  const consent = page.getByRole("checkbox", {
    name: /送信する情報・処理先・保存と削除の説明を確認/,
  });
  if (await consent.isVisible()) {
    await consent.check();
    await page
      .getByRole("button", { name: "同意を保存する", exact: true })
      .click();
  }
  await expect(page.getByText("現在の説明に同意済みです")).toBeVisible();
  const response = await page.request.get("/v1/fixtures/synthetic-notice.png");
  expect(response.ok()).toBeTruthy();
  await page.getByLabel("取り込むファイル").setInputFiles({
    name: "synthetic-notice.png",
    mimeType: "image/png",
    buffer: await response.body(),
  });
  await page
    .getByRole("textbox", { name: "資料のタイトル" })
    .fill(`合成PNG ${Date.now()}`);
  await expectNoOverflow(page);
  const importRequest = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/v1/imports" &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "選択したページを読み取る", exact: true })
    .click();
  const importBody = await (await importRequest).json();
  const documentId = importBody.data.document.id as string;
  await expect(
    page.getByRole("heading", { name: "選択した内容を確定" }),
  ).toBeVisible({ timeout: 60_000 });
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 844 });
    await expectNoOverflow(page);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: test.info().outputPath("review-mobile.png"),
    fullPage: true,
  });
  const beforeItems = (await (await page.request.get("/v1/items")).json())
    .data as { source_document_id: string | null }[];
  expect(
    beforeItems.some((item) => item.source_document_id === documentId),
  ).toBeFalsy();
  await page.getByRole("tab", { name: "取り込んだ原本", exact: true }).click();
  const original = page.getByRole("img", {
    name: "取り込んだ原本の1ページ目",
    exact: true,
  });
  await expect(original).toBeVisible();
  const oldOriginalUrl = await original.getAttribute("src");
  expect(oldOriginalUrl).toBeTruthy();
  await page.getByRole("tab", { name: /候補を確認/ }).click();
  const card = page.locator(".candidate-card").first();
  const savedExcerpt = await card.locator("blockquote").first().innerText();
  const beforeTitle = await card.locator("h2").textContent();
  await card.getByRole("checkbox", { name: /候補 1 を新規登録する/ }).check();
  const title = `本人訂正済み ${Date.now()}`;
  await card.getByRole("textbox", { name: "タイトル" }).fill(title);
  const acknowledgements = card.locator(
    ".acknowledgements input[type=checkbox]",
  );
  for (let index = 0; index < (await acknowledgements.count()); index++)
    await acknowledgements.nth(index).check();
  await card.getByRole("button", { name: "下書き保存", exact: true }).click();
  await expect(
    page.getByText(
      "下書きを保存しました。まだ確定一覧には反映されていません。",
    ),
  ).toBeVisible();
  await page.getByRole("checkbox", { name: /取り込んだ全1ページ/ }).check();
  await page
    .getByRole("button", { name: "選択した1件を確定", exact: true })
    .click();
  await expect(page.getByText("1件を新規に確定しました。")).toBeVisible();
  await expect(
    card.getByRole("checkbox", { name: "確定済み", exact: true }),
  ).toBeDisabled();
  expect(title).not.toBe(beforeTitle);
  const afterItems = (await (await page.request.get("/v1/items")).json())
    .data as { source_document_id: string | null; value: { title: string } }[];
  const fromDocument = afterItems.filter(
    (item) => item.source_document_id === documentId,
  );
  expect(fromDocument).toHaveLength(1);
  expect(fromDocument[0]?.value.title).toBe(title);
  await page.getByText("解析をやり直す", { exact: true }).click();
  await page
    .getByRole("checkbox", {
      name: "未確定の候補・編集を置き換えて、選択済みページを再解析することを確認しました。",
    })
    .check();
  const additionalUsage = page.getByRole("checkbox", {
    name: /追加枠が必要な場合/,
  });
  if (await additionalUsage.isVisible()) await additionalUsage.check();
  const reanalysis = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/v1/documents/${documentId}/extractions` &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "確認して再解析する", exact: true })
    .click();
  expect((await reanalysis).ok()).toBeTruthy();
  await expect
    .poll(
      async () => {
        const result = (
          await (await page.request.get(`/v1/documents/${documentId}`)).json()
        ).data;
        return { generation: result.current_generation, state: result.state };
      },
      { timeout: 60_000 },
    )
    .toEqual({ generation: 2, state: "review_required" });
  await expect(
    page.getByRole("heading", { name: "選択した内容を確定" }),
  ).toBeVisible();
  const afterReanalysis = (await (await page.request.get("/v1/items")).json())
    .data as { source_document_id: string | null; value: { title: string } }[];
  const preserved = afterReanalysis.filter(
    (item) => item.source_document_id === documentId,
  );
  expect(preserved).toHaveLength(1);
  expect(preserved[0]?.value.title).toBe(title);
  await page
    .getByRole("button", { name: "原本だけを削除", exact: true })
    .click();
  await page
    .getByRole("checkbox", {
      name: "削除の範囲と、元に戻せないことを確認しました。",
    })
    .check();
  await page.getByRole("button", { name: "確認した内容を削除する" }).click();
  await expect(
    page.getByText("削除を受け付けました", { exact: true }),
  ).toBeVisible();
  const deletedOriginal = await page.request.get(oldOriginalUrl!);
  expect([403, 404, 410]).toContain(deletedOriginal.status());
  await page.getByRole("button", { name: "予定", exact: true }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(title) }).click();
  await expect(
    page.getByText(/原本は削除済み、削除受付済み、または保存期限切れ/),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "原文の根拠", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".item-detail blockquote").first()).toHaveText(
    savedExcerpt,
  );
  await page.screenshot({
    path: test.info().outputPath("confirmed-source-deleted.png"),
    fullPage: true,
  });
});

test("synthetic PDF: selected pages retain source order, document-only save creates no items", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await signIn(page);
  await page
    .getByRole("button", { name: "お知らせを取り込む", exact: true })
    .click();
  const consent = page.getByRole("checkbox", {
    name: /送信する情報・処理先・保存と削除の説明を確認/,
  });
  if (await consent.isVisible()) {
    await consent.check();
    await page
      .getByRole("button", { name: "同意を保存する", exact: true })
      .click();
  }
  await expect(page.getByText("現在の説明に同意済みです")).toBeVisible();
  const response = await page.request.get("/v1/fixtures/synthetic-notice.pdf");
  expect(response.ok()).toBeTruthy();
  await page.getByLabel("取り込むファイル").setInputFiles({
    name: "synthetic-notice.pdf",
    mimeType: "application/pdf",
    buffer: await response.body(),
  });
  await page.getByRole("textbox", { name: /元PDFのページ番号/ }).fill("3, 1");
  await page.getByLabel("元PDF3ページの回転").selectOption("90");
  const title = `合成PDF ${Date.now()}`;
  await page.getByRole("textbox", { name: "資料のタイトル" }).fill(title);
  await expectNoOverflow(page);
  const importRequest = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/v1/imports" &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "選択したページを読み取る", exact: true })
    .click();
  const documentId = (await (await importRequest).json()).data.document
    .id as string;
  await expect(
    page.getByRole("heading", { name: "選択した内容を確定" }),
  ).toBeVisible({ timeout: 60_000 });
  const document = (
    await (await page.request.get(`/v1/documents/${documentId}`)).json()
  ).data as {
    source_page_count: number;
    selected_page_count: number;
    pages: { source_page_number: number }[];
  };
  expect(document.source_page_count).toBe(3);
  expect(document.selected_page_count).toBe(2);
  expect(document.pages.map((item) => item.source_page_number)).toEqual([3, 1]);
  await page.getByRole("tab", { name: "取り込んだ原本", exact: true }).click();
  await expect(page.locator(".original-pages img")).toHaveCount(2);
  await expect(
    page.getByText("取込 1ページ目（元ファイル 3ページ）", { exact: true }),
  ).toBeVisible();
  await expectNoOverflow(page);
  await page.screenshot({
    path: test.info().outputPath("selected-pdf-mobile.png"),
    fullPage: true,
  });
  await page.getByRole("tab", { name: /候補を確認/ }).click();
  await page.getByRole("checkbox", { name: /取り込んだ全2ページ/ }).check();
  await page
    .getByRole("button", { name: "候補を確定せず、資料のみ保存", exact: true })
    .click();
  await expect(
    page.getByText("資料のみを保存しました。候補は確定していません。", {
      exact: true,
    }),
  ).toBeVisible();
  const items = (await (await page.request.get("/v1/items")).json()).data as {
    source_document_id: string | null;
  }[];
  expect(
    items.some((item) => item.source_document_id === documentId),
  ).toBeFalsy();
  await page
    .getByRole("button", { name: "資料と関連する確定項目を削除", exact: true })
    .click();
  await page
    .getByRole("checkbox", {
      name: "削除の範囲と、元に戻せないことを確認しました。",
    })
    .check();
  await page
    .getByRole("button", { name: "確認した内容を削除する", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "取り込んだ資料", exact: true }),
  ).toBeVisible();
  expect([403, 404, 410]).toContain(
    (await page.request.get(`/v1/documents/${documentId}`)).status(),
  );
});
