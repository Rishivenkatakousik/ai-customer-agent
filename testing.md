# Manual testing guide

How to test the running app by hand. Assumes the services are up:

| Service | URL | Check |
|---|---|---|
| Frontend | http://localhost:3001 | Opens the sign-in page |
| Backend | http://localhost:4000 | `curl localhost:4000/health/ready` returns `ready` |
| AI service | http://localhost:8000 | `curl localhost:8000/agent/health` shows `openai_configured: true` |

Port 3000 belongs to another project's container, so use 3001.

To start everything from scratch, see the README ("Getting started").

## Test accounts

| Role | Login | Password |
|---|---|---|
| Customer (owns orders #1001–#1010) | `demo@example.com` | `Demo1234!` |
| Admin | `admin@example.com` | `Admin1234!` |
| Any other customer | find the email on the admin Customers page | `Password123!` |

## Demo orders

| Order | Situation | Expected behaviour |
|---|---|---|
| 1001 | Pending, placed 2 h ago | Can be cancelled |
| 1002 | Processing, placed 20 h ago | Can be cancelled |
| 1003 | Processing, placed 5 days ago | Cancel refused: window expired |
| 1004 | Shipped, in transit | Tracking shows; cancel refused |
| 1006 | Delivered | Refund button shows |
| 1007 | Delivered, refund processed | Refund shown as processed |
| 1009 | Cancelled | Refund approved |
| 1010 | Delivered, refund pending | Admin can approve it |

Cancelling 1001 or 1002 changes data. To reset, run `cd backend && npm run db:seed`.

## Customer checks (sign in as demo)

1. **Sign-in:** a wrong password shows "Incorrect email or password". Visiting `/admin` redirects to `/dashboard`.
2. **Dashboard:** shows recent orders, open tickets and conversations.
3. **Orders:** filter by status; open #1004 and check the tracking timeline; open #1006 and check the refund button.
4. **Chat (main test):**
   - "Where is order 1004?" — status lines appear, then the reply streams in.
   - "What is your refund policy?" — the reply has a **[1]** citation and a Sources list.
   - "How long does standard shipping take?" — the shipping document is cited.
   - "Please cancel order 1002" — an approval card appears and the input is locked. Reload the page: the card should still be there.
     - Click **No, keep it**: the order stays unchanged.
     - Ask again and click **Yes, cancel it**: the order shows as cancelled with a refund.
   - "cancel order 1003" — the agent explains why it can't be cancelled; no approval card.
   - "I was charged twice, I want a person" — a ticket is created and the "with our support team" banner appears. A follow-up message gets a fixed note, not an AI reply.
   - "help" — the agent asks what you need.
   - "do you sell bicycles?" — "I don't have that information", no citation.
5. **Tickets:** open a new ticket from the dialog; it appears in the list.
6. **Responsive:** at phone width the menu slides out and the chat input stays on screen.

## Admin checks (sign in as admin)

1. **Overview:** shows counts and the escalated conversations list.
2. **Conversations:** filter by "Escalated" and open one. The transcript shows intent, tools, latency and tokens for each reply. Set the linked ticket to Resolved; the conversation returns to active.
3. **Tickets:** change status and priority inline.
4. **Customers:** search "dana", open the customer, and approve the pending refund on order 1010.
5. **Knowledge base:** upload a PDF, DOCX or TXT and wait for **Ready** (the page refreshes itself). Upload a renamed `.exe` and check it is rejected. Delete a document and confirm the dialog.
6. **Agent performance:** change the date range; charts redraw, and "View as table" shows the numbers.

## Negative and edge tests

- **Other customers' data:** signed in as demo, open an order that isn't yours (e.g. `/orders/1011`). It should show "Order not found".
- **Double submit:** click "Yes, cancel it" twice quickly. Only one cancellation should happen.
- **Session expiry:** delete the `token` cookie in dev tools, then click something. You should be sent to `/login?next=...`.
- **Rate limit:** send about 25 chat messages in a minute. Around the 21st, the send is refused.

## What to watch

- **Terminals:** the backend and AI service log errors; report anything marked `ERROR`.
- **Browser console:** the only expected error is the 401 from the wrong-password test.

## Reporting problems

Note the page, the steps, and what you saw. Error responses include a `requestId`; search for it in the backend log to find the matching lines.
