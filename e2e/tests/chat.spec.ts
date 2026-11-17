/** Browser smoke test: sign in, chat, approve a cancellation, and see it as an admin. */
import { expect, test } from "@playwright/test";

import { ADMIN, DEMO } from "./helpers";

test("a customer cancels an order through the chat, and the admin sees the conversation", async ({ page, browser }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  // --- Sign in
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email").fill(DEMO.email);
  await page.getByLabel("Password").fill(DEMO.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole("heading", { name: "Hi, Dana" })).toBeVisible();

  // --- Ask a policy question: the reply streams in and cites its source
  await page.goto("/chat");
  const composer = page.getByRole("textbox", { name: "Message" });
  const sendButton = page.getByRole("button", { name: "Send message" });
  /** Types a message and sends it once the previous reply has finished (the button is disabled until then). */
  const send = async (text: string) => {
    await composer.fill(text);
    await expect(sendButton).toBeEnabled();
    await sendButton.click();
  };
  await send("How long does standard shipping take?");
  await expect(page).toHaveURL(/\/chat\/[0-9a-f-]{36}$/);
  await expect(page.getByText("shipping-policy.docx")).toBeVisible();

  // --- Ask to cancel: an approval card appears and the composer locks
  await send("Please cancel order 1003");
  // 1003 is past the cancellation window, so the agent explains instead of asking.
  await expect(page.getByText("This order cannot be cancelled", { exact: false }).last()).toBeVisible();
  await expect(page.getByRole("button", { name: "Yes, cancel it" })).toHaveCount(0);

  await send("Then cancel order 1002 please");
  await expect(page.getByText("Cancel order #1002?")).toBeVisible();
  await expect(composer).toBeDisabled();

  // --- The request survives a reload, then gets approved
  await page.reload();
  await page.getByRole("button", { name: "Yes, cancel it" }).click();
  await expect(page.getByText("You approved this")).toBeVisible();
  await expect(page.getByText("the order has now been cancelled", { exact: false }).last()).toBeVisible();
  await expect(composer).toBeEnabled();
  const conversationUrl = page.url();

  // --- The order page agrees
  await page.goto("/orders/1002");
  await expect(page.getByText("Cancelled").first()).toBeVisible();
  await expect(page.getByText(/Refund #\d+/)).toBeVisible();

  // --- Customers cannot open the admin area
  await page.goto("/admin");
  await expect(page).toHaveURL(/\/dashboard$/);

  // --- The admin sees the same conversation with the agent's working shown
  const adminPage = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  await adminPage.goto("/login");
  await adminPage.getByLabel("Email").fill(ADMIN.email);
  await adminPage.getByLabel("Password").fill(ADMIN.password);
  await adminPage.getByRole("button", { name: "Sign in" }).click();
  await expect(adminPage).toHaveURL(/\/admin$/);
  await adminPage.goto(conversationUrl.replace("/chat/", "/admin/conversations/"));
  await expect(adminPage.getByText("ORDER_CANCELLATION").first()).toBeVisible();
  await expect(adminPage.getByText("cancel_order", { exact: false }).first()).toBeVisible();
  await expect(adminPage.getByText("approved", { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});
