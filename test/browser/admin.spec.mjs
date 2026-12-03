import { test, expect } from "@playwright/test";

async function login(page) {
  await page.goto("/admin");
  await expect(page.getByRole("heading", { name: "欢迎回到 XSearch" })).toBeVisible();
  await page.getByLabel("管理密码", { exact: true }).fill("ui-admin-password-only");
  await page.getByRole("button", { name: "连接控制台" }).click();
  await expect(page.locator("#app")).toBeVisible();
}

test("desktop console, secure session, tabs, filters and cooldown dialog", async ({ page, context }) => {
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await login(page);
  await expect(page.locator("#stats .stat")).toHaveCount(4);
  await expect(page.locator("#stats")).toContainText("今日检索调用");
  await expect(page.locator("#chart svg")).toBeVisible();
  await expect(page.locator("#pool-ring")).toContainText("8 个账号");
  await expect(page.locator("#toast")).not.toHaveClass(/show/);
  await page.screenshot({ path: "test-results/admin-desktop.png", fullPage: true, animations: "disabled" });
  const cookies = await context.cookies();
  expect(cookies.some(c => c.name === "xsearch-admin" && c.httpOnly && c.sameSite === "Strict")).toBe(true);
  expect(await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }))).not.toContain("ui-admin-password-only");
  await page.reload();
  await expect(page.locator("#app")).toBeVisible();
  await page.getByRole("tab", { name: "账号池", exact: true }).click();
  await expect(page.locator("#account-rows tr")).toHaveCount(8);
  await page.locator("#account-status").selectOption("cooling");
  await expect(page.locator("#account-rows tr")).toHaveCount(1);
  await page.getByRole("button", { name: "解除冷却", exact: true }).first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("tab", { name: "请求记录" }).click();
  await expect(page.locator("#request-rows tr")).toHaveCount(6);
  await page.locator("#request-outcome").selectOption("empty");
  await expect(page.locator("#request-rows tr")).toHaveCount(1);
  await page.getByRole("tab", { name: "连接与配置" }).click();
  await expect(page.locator("#endpoint")).toHaveValue("http://127.0.0.1:8791/mcp");
  await expect(page.locator("#client-config")).not.toContainText("ui-admin-password-only");
  await page.getByRole("button", { name: "切换到深色主题" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.screenshot({ path: "test-results/admin-dark.png", fullPage: true });
  await page.getByRole("button", { name: "退出", exact: true }).click();
  await expect(page.locator("#gate")).toBeVisible();
  expect((await context.cookies()).filter(c => c.name === "xsearch-admin")).toHaveLength(0);
  expect(errors).toEqual([]);
});

test("Playground renders safely, switches JSON and supports cancellation", async ({ page }) => {
  await login(page);
  await page.getByRole("tab", { name: "Playground", exact: true }).click();
  await page.route("**/admin/api/playground", route => route.fulfill({ json: {
    query: "Workers", searched_queries: [], count: 1, days: 7, handles: [], attempts: 2, elapsed_ms: 300, warnings: [],
    posts: [{ id: "1990000000000000001", handle: "Cloudflare", author: "Cloudflare", text: '<img src=x onerror="window.injected=true"> Workers', created_at: new Date().toISOString(), likes: 12 }],
  } }));
  await page.getByLabel("搜索内容").fill("Workers");
  await page.getByRole("button", { name: "运行搜索" }).click();
  await expect(page.locator(".post")).toHaveCount(1);
  await expect(page.locator(".post-text")).toContainText("<img");
  expect(await page.evaluate(() => window.injected)).toBeUndefined();
  await expect(page.locator(".post img")).toHaveCount(0);
  await page.screenshot({ path: "test-results/admin-posts.png", fullPage: true, animations: "disabled" });
  await page.getByRole("button", { name: "JSON", exact: true }).click();
  await expect(page.locator("#result-json")).toContainText('"count": 1');
  await page.screenshot({ path: "test-results/admin-playground.png", fullPage: true });
  await page.unroute("**/admin/api/playground");
  let pending;
  await page.route("**/admin/api/playground", route => { pending = route; });
  await page.getByRole("button", { name: "运行搜索" }).click();
  await expect(page.getByRole("button", { name: "取消", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await page.getByRole("button", { name: "推文", exact: true }).click();
  await expect(page.locator("#result-cards")).toContainText("已取消本次检索");
  await pending?.abort().catch(() => {});
  await page.locator("#tool").selectOption("x_thread");
  await expect(page.getByLabel("推文链接 / Status ID")).toBeVisible();
  await expect(page.locator("#days-field")).toBeHidden();
});

test("mobile layout and keyboard tabs without horizontal page overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await expect(page.locator(".stats .stat")).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page.locator("#toast")).not.toHaveClass(/show/);
  await page.screenshot({ path: "test-results/admin-mobile.png", fullPage: true, animations: "disabled" });
  await page.getByRole("tab", { name: "运行概览", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "账号池", exact: true })).toHaveAttribute("aria-selected", "true");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("create and revoke client keys from the console without revealing them again", async ({ page, request }) => {
  await login(page);
  await page.getByRole("tab", { name: "调用密钥", exact: true }).click();
  await page.locator("#key-form").getByLabel("名称 / 备注", { exact: true }).fill("Browser test client");
  await page.getByRole("button", { name: "创建密钥", exact: true }).click();
  const dialog = page.locator("#new-key-dialog");
  await expect(dialog).toBeVisible();
  const token = await page.locator("#new-key-value").inputValue();
  expect(token).toMatch(/^xsk_[a-f0-9]{64}$/);
  await dialog.getByRole("button", { name: "我已保存，关闭" }).click();
  await expect(page.locator("#new-key-value")).toHaveValue("");
  await expect(page.locator("#key-rows")).not.toContainText(token);
  const call = () => request.post("/mcp", { headers: { Authorization: "Bearer " + token, Accept: "application/json, text/event-stream" }, data: { jsonrpc: "2.0", id: 1, method: "tools/list" } });
  expect((await call()).status()).toBe(200);
  const row = page.locator("#key-rows tr").filter({ hasText: "Browser test client" });
  await row.getByRole("button", { name: "停用", exact: true }).click();
  await page.locator("#key-action-dialog").getByRole("button", { name: "确认停用" }).click();
  await expect(row).toContainText("已停用");
  expect((await call()).status()).toBe(401);
  await page.screenshot({ path: "test-results/admin-keys.png", fullPage: true, animations: "disabled" });
  await row.getByRole("button", { name: "启用", exact: true }).click();
  await page.locator("#key-action-dialog").getByRole("button", { name: "确认启用" }).click();
  await expect(row).toContainText("已启用");
  expect((await call()).status()).toBe(200);
  await row.getByRole("button", { name: "删除", exact: true }).click();
  await page.locator("#key-action-dialog").getByRole("button", { name: "确认删除" }).click();
  await expect(page.locator("#key-rows")).not.toContainText("Browser test client");
  expect((await call()).status()).toBe(401);
});

for (const width of [1440, 390]) {
  test(`account search text clears its leading icon at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await login(page);
    await page.getByRole("tab", { name: "账号池", exact: true }).click();
    const input = page.getByRole("searchbox", { name: "搜索账号摘要" });
    await expect(input).toBeVisible();
    const geometry = await input.evaluate(element => {
      const field = element.closest(".search-field");
      const icon = field.querySelector(".icon").getBoundingClientRect();
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        gap: rect.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft) - icon.right,
        centerDifference: Math.abs((icon.top + icon.bottom - rect.top - rect.bottom) / 2),
      };
    });
    expect(geometry.gap).toBeGreaterThanOrEqual(6);
    expect(geometry.centerDifference).toBeLessThanOrEqual(1);
    await page.locator(".search-field").screenshot({ path: `test-results/account-search-${width}.png` });
    const id = await page.locator("#account-rows tr").first().locator("td").first().getAttribute("title");
    await input.fill(id.slice(0, 8));
    await expect(page.locator("#account-rows tr")).toHaveCount(1);
    await expect(page.locator("#account-rows tr td").first()).toHaveAttribute("title", id);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
