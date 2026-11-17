/**
 * Integration tests over HTTP against the production containers: Caddy -> backend ->
 * AI service -> backend's internal API -> Postgres, with only OpenAI replaced by a stub.
 * They check that the services are wired together correctly, which unit tests cannot.
 */
import { expect, test, type APIRequestContext } from "@playwright/test";

import { ADMIN, DEMO, conversationOf, decide, doneOf, say, signIn, transcript } from "./helpers";

let customer: APIRequestContext;
let admin: APIRequestContext;

test.beforeAll(async ({ baseURL }) => {
  customer = await signIn(baseURL!, DEMO);
  admin = await signIn(baseURL!, ADMIN);
});
test.afterAll(async () => {
  await customer.dispose();
  await admin.dispose();
});

test.describe("what is reachable from outside", () => {
  test("the web app and public API are; internal services are not", async ({ request }) => {
    expect((await request.get("/login")).status()).toBe(200);
    expect((await request.get("/api/products?limit=1")).status()).toBe(200);

    // The backend's service-to-service API and the AI service itself are not routed at all.
    expect((await request.get("/internal/v1/orders")).status()).toBe(404);
    expect((await request.get("/agent/health")).status()).toBe(404);
    expect((await request.post("/agent/chat", { data: {} })).status()).toBe(404);
  });

  test("sessions use a secure, httpOnly cookie and the API needs one", async ({ request }) => {
    expect((await request.get("/api/orders")).status()).toBe(401);

    const login = await request.post("/api/auth/login", { data: DEMO });
    const cookie = login.headers()["set-cookie"] ?? "";
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(login.headers()["strict-transport-security"]).toContain("max-age");

    const me = await request.get("/api/auth/me");
    expect((await me.json()).data.email).toBe(DEMO.email);
  });

  test("admin routes are closed to customers", async () => {
    expect((await customer.get("/api/admin/metrics")).status()).toBe(403);
    expect((await admin.get("/api/admin/metrics")).status()).toBe(200);
  });
});

test.describe("the agent, end to end", () => {
  test("tracks an order by calling the backend as that customer", async () => {
    const events = await say(customer, "Where is order 1004?");

    expect(events.map((e) => e.event)).toContain("status");
    expect(events.filter((e) => e.event === "token").length).toBeGreaterThan(3); // streamed through Caddy
    expect(doneOf(events).event).toBe("done");
    expect(doneOf(events).data.message).toContain("Tell the customer where the order is");

    const { messages } = await transcript(admin, conversationOf(events));
    expect(messages.at(-1)!.metadata).toMatchObject({
      intent: "ORDER_TRACKING",
      toolsUsed: ["get_order_details", "track_shipment"],
    });
    expect(messages.at(-1)!.metadata.usage.promptTokens).toBeGreaterThan(0);
    expect(messages.at(-1)!.metadata.toolFailures).toBeUndefined();
  });

  test("cannot see another customer's order", async () => {
    const events = await say(customer, "Where is order 1011?");
    expect(doneOf(events).data.message).toContain("was not found on this customer's account");

    const { messages } = await transcript(admin, conversationOf(events));
    expect(messages.at(-1)!.metadata.toolsUsed).toEqual(["get_order_details"]); // no tracking lookup followed
  });

  test("answers a policy question from the knowledge base with a citation", async () => {
    const events = await say(customer, "How long does standard shipping take?");
    const done = doneOf(events).data;

    expect(done.message).toContain("[1]");
    expect(done.sources.map((s: { filename: string }) => s.filename)).toEqual(["shipping-policy.docx"]);
  });

  test("uses a tool chosen by the model for a product question", async () => {
    const events = await say(customer, "What is the price of the AeroBuds?");
    const { messages } = await transcript(admin, conversationOf(events));
    expect(messages.at(-1)!.metadata).toMatchObject({ intent: "PRODUCT_INFORMATION", toolsUsed: ["search_products"] });
  });

  test("cancels an order only after approval, exactly once", async () => {
    const before = await (await customer.get("/api/orders/1001")).json();
    expect(before.data.status).toBe("pending");

    // 1. Ask: the agent pauses and nothing changes.
    const asked = await say(customer, "Please cancel order 1001");
    const conversationId = conversationOf(asked);
    expect(asked.map((e) => e.event).slice(-2)).toEqual(["interrupt", "done"]);
    expect(asked.at(-2)!.data).toMatchObject({ type: "cancel_order", order_id: 1001 });
    expect(doneOf(asked).data).toMatchObject({ awaitingApproval: true, conversationStatus: "awaiting_approval" });
    expect((await (await customer.get("/api/orders/1001")).json()).data.status).toBe("pending");

    // 2. No new messages until the customer answers.
    const blocked = await customer.post("/api/chat", { data: { conversationId, message: "hello?" } });
    expect(blocked.status()).toBe(409);
    expect((await blocked.json()).error.code).toBe("APPROVAL_PENDING");

    // 3. Approve: the order is cancelled and a refund is opened.
    const approved = await decide(customer, conversationId, true);
    expect(doneOf(approved).data.message).toContain("the order has now been cancelled");
    expect((await (await customer.get("/api/orders/1001")).json()).data.status).toBe("cancelled");
    const refunds = (await (await customer.get("/api/refunds?orderId=1001")).json()).data;
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ status: "approved", amount: before.data.totalAmount });

    // 4. Approving again does nothing.
    const again = await customer.post(`/api/chat/${conversationId}/resume`, { data: { approved: true } });
    expect(again.status()).toBe(409);
    expect((await (await customer.get("/api/refunds?orderId=1001")).json()).data).toHaveLength(1);

    const { messages } = await transcript(admin, conversationId);
    expect(messages.at(-1)!.metadata.toolsUsed).toEqual(["get_order_details", "check_cancellation", "cancel_order"]);
    expect(messages.find((m) => m.metadata.interrupt)!.metadata.interrupt.decision).toBe("approved");
  });

  test("leaves the order alone when the customer declines", async () => {
    const asked = await say(customer, "Please cancel order 1002");
    const declined = await decide(customer, conversationOf(asked), false);

    expect(doneOf(declined).data.message).toContain("DECLINED");
    expect((await (await customer.get("/api/orders/1002")).json()).data.status).toBe("processing");
  });

  test("does not offer to cancel an order that has shipped", async () => {
    const events = await say(customer, "cancel order 1004");
    expect(events.map((e) => e.event)).not.toContain("interrupt");
    expect(doneOf(events).data.message).toContain("This order cannot be cancelled");
  });

  test("hands over to a person: ticket, escalated conversation, AI stays out", async () => {
    const events = await say(customer, "I was charged twice, I want to talk to a real person");
    const conversationId = conversationOf(events);
    const done = doneOf(events).data;

    expect(done.conversationStatus).toBe("escalated");
    expect(done.ticketId).toBeGreaterThan(3000);
    const ticket = (await (await admin.get(`/api/tickets/${done.ticketId}`)).json()).data;
    expect(ticket).toMatchObject({ source: "agent", priority: "high", status: "open", conversationId });

    const followUp = await say(customer, "My bank reference is 8841", conversationId);
    expect(doneOf(followUp).data.message).toContain("with our support team");
    expect((await transcript(admin, conversationId)).messages.at(-1)!.metadata).toEqual({ paused: true });

    // Resolving the ticket gives the conversation back to the assistant.
    await admin.patch(`/api/tickets/${done.ticketId}`, { data: { status: "resolved" } });
    expect((await transcript(admin, conversationId)).status).toBe("active");
  });

  test("asks a clarifying question when the message is too vague", async () => {
    const events = await say(customer, "help");
    expect(doneOf(events).data.message).toBe("Sure, what do you need help with?");
  });
});

test.describe("knowledge base", () => {
  test("an uploaded document becomes searchable, and can be removed", async () => {
    const upload = await admin.post("/api/knowledge/upload", {
      multipart: {
        file: {
          name: "price-match.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("Price match promise: if Brightcart lowers a price within 14 days of purchase we refund the difference."),
        },
      },
    });
    expect(upload.status()).toBe(201);
    const { id } = (await upload.json()).data;

    // Ingestion runs in the AI service and reports back.
    await expect
      .poll(async () => {
        const documents = (await (await admin.get("/api/knowledge/documents")).json()).data;
        return documents.find((d: { id: string }) => d.id === id)?.processingStatus;
      })
      .toBe("ready");

    const search = await admin.post("/api/knowledge/search", { data: { query: "price match promise lowers price", k: 3 } });
    expect(search.status()).toBe(200);
    expect((await search.json()).data.results[0]).toMatchObject({ filename: "price-match.txt", documentId: id });

    expect((await admin.delete(`/api/knowledge/documents/${id}`)).status()).toBe(204);
    const after = await (await admin.post("/api/knowledge/search", { data: { query: "price match promise lowers price" } })).json();
    expect(after.data.results.map((r: { filename: string }) => r.filename)).not.toContain("price-match.txt");
  });

  test("rejects files that are not what they claim to be", async () => {
    const fake = await admin.post("/api/knowledge/upload", {
      multipart: { file: { name: "fake.pdf", mimeType: "application/pdf", buffer: Buffer.from("this is not a pdf") } },
    });
    expect(fake.status()).toBe(400);
    expect((await customer.get("/api/knowledge/documents")).status()).toBe(403);
  });
});

test("metrics reflect the turns that just ran", async () => {
  const metrics = (await (await admin.get("/api/admin/metrics?days=1")).json()).data;
  expect(metrics.agent.runs).toBeGreaterThanOrEqual(8);
  expect(metrics.agent.errorRate).toBe(0);
  expect(metrics.agent.intents.map((i: { intent: string }) => i.intent)).toEqual(
    expect.arrayContaining(["ORDER_TRACKING", "ORDER_CANCELLATION", "FAQ", "HUMAN_ESCALATION"]),
  );
});
