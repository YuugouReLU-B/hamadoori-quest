import { expect, test } from "../../e2e-test-helpers";

/**
 * ベータ終了モード（src/lib/utils/beta-end-mode.ts の BETA_END_AT を過ぎた後）の振る舞い。
 *
 * playwright.config.ts が、終了時刻を過ぎていればこのフォルダを、過ぎていなければ
 * tests/e2e/beta-active/ を流す。終了後の本番と同じビルドに対して確かめる。
 */

const BETA_ENDED_PATH = "/beta-ended";

test.describe("ベータ終了モード", () => {
  test("未ログインで画面を開くと終了ページへ集まり、元のクエリは引き継がない", async ({
    page,
  }) => {
    for (const path of [
      "/",
      "/ranking",
      "/missions/seed-cleanup",
      "/sign-in?returnUrl=%2Fmissions%2Ffoo",
      "/?cv=e2e-campaign-cookie",
    ]) {
      await page.goto(path);
      await expect(page, `${path} は終了ページへ`).toHaveURL(
        new RegExp(`${BETA_ENDED_PATH}$`),
      );
    }

    // ?cv= は終了ページへの転送で落ちるので、キャンペーンの cookie は付かない
    const cookies = await page.context().cookies();
    expect(cookies.find((c) => c.name === "campaign_code")).toBeUndefined();
  });

  test("終了ページに終了の案内と、管理者のためのLINEログインと規約のリンクがある", async ({
    page,
  }) => {
    await page.goto(BETA_ENDED_PATH);

    await expect(
      page.getByRole("heading", { name: "ベータ期間は終了しました" }),
    ).toBeVisible();
    await expect(page.getByTestId("line-login-button")).toBeVisible();
    await expect(
      page.getByRole("main").getByRole("link", { name: "利用規約" }),
    ).toHaveAttribute("href", "/terms");
    await expect(
      page
        .getByRole("main")
        .getByRole("link", { name: "プライバシーポリシー" }),
    ).toHaveAttribute("href", "/privacy");
  });

  test("規約とプライバシーポリシーは終了後も開ける", async ({ page }) => {
    for (const path of ["/terms", "/privacy"]) {
      const res = await page.goto(path);
      expect(res?.status(), `${path} の状態`).toBe(200);
      await expect(page).toHaveURL(new RegExp(`${path}$`));
    }
  });

  test("API は 503 と Retry-After を返す（認証と計測の口は除く）", async ({
    request,
  }) => {
    const res = await request.get("/api/users/someone/activity-timeline", {
      maxRedirects: 0,
    });
    expect(res.status()).toBe(503);
    expect(res.headers()["retry-after"]).toBe("3600");
    expect(res.headers()["cache-control"]).toContain("no-store");
    expect(await res.json()).toMatchObject({ error: "service_unavailable" });

    // 終了ページの閲覧数を取るビーコンは止めない
    const beacon = await request.post("/api/analytics/collect", {
      data: {},
      maxRedirects: 0,
    });
    expect(beacon.status()).not.toBe(503);
  });

  test("管理画面は終了ページへ飛ばさない（未ログインはログインへ誘導）", async ({
    request,
  }) => {
    const res = await request.get("/admin/missions", { maxRedirects: 0 });
    expect(res.status()).toBeGreaterThanOrEqual(300);
    expect(res.status()).toBeLessThan(400);
    const location = res.headers().location ?? "";
    expect(location).not.toContain(BETA_ENDED_PATH);
    expect(location).toContain("returnUrl=%2Fadmin%2Fmissions");
  });

  test("ログイン済みでも利用者の画面は終了ページへ集まり、管理者でなければ管理画面は 404", async ({
    signedInPage,
  }) => {
    // signedInPage は "/" を開いた状態で渡される
    await expect(signedInPage).toHaveURL(new RegExp(`${BETA_ENDED_PATH}$`));

    await signedInPage.goto("/ranking");
    await expect(signedInPage).toHaveURL(new RegExp(`${BETA_ENDED_PATH}$`));

    const res = await signedInPage.goto("/admin/missions");
    expect(res?.status()).toBe(404);
    await expect(signedInPage).toHaveURL(/\/admin\/missions$/);
  });

  test("終了ページのLINEボタンから正しいauthorize URLへ遷移する", async ({
    page,
  }) => {
    // LINE への実通信は行わず、遷移先URLだけを検証する
    const captured: { url?: URL } = {};
    await page.route("https://access.line.me/**", async (route) => {
      captured.url = new URL(route.request().url());
      await route.fulfill({ status: 200, body: "stub" });
    });

    await page.goto(BETA_ENDED_PATH);
    await page.getByTestId("line-login-button").click();

    await expect
      .poll(() => captured.url?.pathname, { timeout: 15000 })
      .toBe("/oauth2/v2.1/authorize");
    const params = captured.url?.searchParams;
    expect(params?.get("response_type")).toBe("code");
    expect(params?.get("scope")).toBe("profile openid");
    expect(params?.get("redirect_uri")).toContain("/api/auth/line-callback");

    const cookies = await page.context().cookies();
    const stateCookie = cookies.find((c) => c.name === "line_login_state");
    expect(stateCookie?.httpOnly).toBe(true);
    expect(stateCookie?.value).toBe(params?.get("state"));
  });

  test("LINEログインの戻り口は終了後も動く（state不一致は自動ログインを切ってやり直す）", async ({
    page,
  }) => {
    await page.route("https://access.line.me/**", (route) =>
      route.fulfill({ status: 200, body: "stub" }),
    );

    await page.goto("/api/auth/line-callback?code=dummy&state=forged");

    await expect(page).toHaveURL(/access\.line\.me\/oauth2\/v2\.1\/authorize/);
    const params = new URL(page.url()).searchParams;
    expect(params.get("disable_auto_login")).toBe("true");
    expect(params.get("state")).toMatch(/^r\./);
  });
});
