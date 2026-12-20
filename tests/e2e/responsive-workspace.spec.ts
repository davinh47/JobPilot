import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("jobpilot:interface-tour:v3", "complete"));
});

test("compact navigation restores keyboard focus after Escape", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Compact navigation is only available on phones.");
  await page.goto("/settings");
  const trigger = page.getByRole("button", { name: /更多导航|more navigation/i });
  await trigger.click();
  const menu = page.getByRole("region", { name: /更多导航|more navigation/i });
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("settings actions retain readable width on compact screens", async ({ page, isMobile }) => {
  test.skip(!isMobile, "Verifies the compact grid placement.");
  await page.goto("/settings");
  const actions = page.locator(".settings-list section > .button");
  await expect(actions.first()).toBeVisible();
  expect(await actions.count()).toBeGreaterThan(0);
  for (const action of await actions.all()) {
    await expect(action).toBeVisible();
    const box = await action.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeLessThan(75);
  }
});

test("status dialog traps focus and returns it on cancel", async ({ page }) => {
  await page.goto("/pipeline");
  const trigger = page.getByRole("button", { name: /管理状态|Manage statuses/i });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: /管理申请状态|Manage application statuses/i });
  await expect(dialog).toBeVisible();
  const first = dialog.getByRole("button", { name: /^(关闭|Close)$/i });
  await expect(first).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: /^(完成|Done)$/i })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(first).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test("forms fit narrow phone and tablet widths", async ({ page, isMobile }) => {
  test.skip(isMobile, "Runs explicit viewport widths once.");
  for (const width of [320, 820, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of ["/matches", "/pipeline", "/settings", "/preferences", "/resumes/new", "/resumes/import"]) {
      await page.goto(route);
      await expect(page.locator("h1")).toBeVisible();
      if (width === 820) await expect(page.getByRole("button", { name: /切换到英文|Switch to Chinese/i })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${route} at ${width}px`).toBeLessThanOrEqual(1);
    }
  }
});

test("the Chinese setup introduction never leaves a single character on the last line", async ({ page, isMobile }) => {
  test.skip(isMobile, "Covers explicit desktop and phone widths.");
  await page.goto("/");
  const intro = page.locator(".activation-hero p");
  await expect(intro).toBeVisible();
  for (const width of [1280, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const lastLineWidth = await intro.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const lines = Array.from(range.getClientRects()).filter((rect) => rect.width > 0);
      const last = lines.at(-1)!;
      const start = Math.min(...lines.filter((rect) => rect.bottom > last.top).map((rect) => rect.left));
      return (last.right - start) / parseFloat(getComputedStyle(element).fontSize);
    });
    expect(lastLineWidth, `Last line at ${width}px`).toBeGreaterThan(3);
  }
});

test("the English resume introduction stays readable beside the language switcher", async ({ page, isMobile, baseURL }) => {
  test.skip(isMobile, "Uses a tablet viewport.");
  await page.context().addCookies([{ name: "jobpilot_locale", value: "en-US", url: baseURL! }]);
  await page.setViewportSize({ width: 768, height: 900 });
  await page.goto("/resumes/new?language=zh");
  const description = page.locator(".page-description");
  await expect(description).toContainText("Start with structured sections");
  const lineCount = await description.evaluate((element) =>
    element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight),
  );
  expect(lineCount).toBeLessThanOrEqual(4);
  await expect(page.getByRole("link", { name: "English", exact: true })).toBeInViewport();
});

test("model selection is fixed and the local agent form never includes an API key", async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/settings");
  await page.getByRole("button", { name: "OpenAI", exact: true }).click();
  const model = page.locator('select[name="aiModel"]');
  await model.selectOption("gpt-6.3-astra");
  await expect(page.locator('select[name="aiModelStrategy"]')).toHaveValue("fixed");
  await page.locator('input[name="apiKey"]').fill("synthetic-test-key");
  await page.getByRole("button", { name: /本机 Agent|Local agent/ }).click();
  await expect(page.locator('input[name="apiKey"]')).toHaveCount(0);
  await page.locator(".agent-choices button").filter({ hasText: "WorkBuddy" }).click();
  await expect(page.locator(".agent-guide")).toContainText("codebuddy");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.getByRole("button", { name: "DeepSeek", exact: true }).click();
  await expect(page.locator('input[name="apiKey"]')).toHaveValue("");
});
