/**
 * Fills the database with a simulated e-commerce shop for development and demos.
 *
 *   npm run db:seed
 *
 * It REPLACES all users, products, orders, shipments, refunds, tickets and
 * conversations. Knowledge-base documents are left alone. Refuses to run with
 * NODE_ENV=production.
 */
import { faker } from '@faker-js/faker';
import { sql } from 'drizzle-orm';
import { env } from '../config/env.js';
import { hashPassword } from '../utils/password.js';
import { db, pool } from './index.js';
import {
  agentRuns,
  auditLogs,
  conversations,
  messages,
  orderItems,
  orders,
  products,
  refundRequests,
  shipments,
  supportTickets,
  users,
  type MessageMetadata,
  type Order,
  type RefundRequest,
  type Shipment,
  type ShipmentEvent,
  type SupportTicket,
} from './schema.js';

if (env.isProduction) {
  console.error('Refusing to seed: NODE_ENV is "production".');
  process.exit(1);
}

faker.seed(42);

const DEMO_ACCOUNTS = {
  admin: { email: 'admin@example.com', password: 'Admin1234!' },
  customer: { email: 'demo@example.com', password: 'Demo1234!' },
  otherCustomersPassword: 'Password123!',
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const now = Date.now();
const ago = (ms: number) => new Date(now - ms);
const cents = (value: number) => Math.round(value * 100) / 100;

// ---------------------------------------------------------------------------
// Catalogue
// ---------------------------------------------------------------------------

const CATALOGUE: { name: string; category: string; price: number; description: string }[] = [
  { name: 'AeroBuds Pro Wireless Earbuds', category: 'audio', price: 129.99, description: 'Active noise cancelling earbuds with 30-hour battery life (with case), IPX4 water resistance and wireless charging.' },
  { name: 'AeroBuds Lite Wireless Earbuds', category: 'audio', price: 59.99, description: 'Lightweight everyday earbuds with 20-hour battery life and touch controls.' },
  { name: 'SoundArc Over-Ear Headphones', category: 'audio', price: 199.0, description: 'Over-ear Bluetooth headphones with adaptive noise cancelling, 40-hour battery and a foldable design.' },
  { name: 'PulseBar Portable Speaker', category: 'audio', price: 79.5, description: 'Waterproof (IP67) portable Bluetooth speaker with 12 hours of playtime and stereo pairing.' },
  { name: 'StudioCast USB Microphone', category: 'audio', price: 109.0, description: 'Cardioid USB-C condenser microphone for podcasts and calls, with a built-in mute button and desk stand.' },
  { name: 'Lumen 27" 4K Monitor', category: 'computing', price: 349.99, description: '27-inch 4K IPS monitor, 60 Hz, USB-C with 65 W power delivery, height-adjustable stand.' },
  { name: 'Lumen 34" Ultrawide Monitor', category: 'computing', price: 529.0, description: '34-inch curved ultrawide QHD monitor, 144 Hz, HDR400, two HDMI and one DisplayPort input.' },
  { name: 'KeyFlow Mechanical Keyboard', category: 'computing', price: 94.99, description: 'Hot-swappable 75% mechanical keyboard with tactile switches, white backlight, USB-C and Bluetooth.' },
  { name: 'GlidePoint Ergonomic Mouse', category: 'computing', price: 49.99, description: 'Vertical ergonomic wireless mouse with adjustable DPI and a 3-month rechargeable battery.' },
  { name: 'DockOne 9-in-1 USB-C Hub', category: 'computing', price: 64.0, description: 'USB-C hub with HDMI 4K, Ethernet, SD/microSD, three USB-A ports and 100 W passthrough charging.' },
  { name: 'VaultDrive 1TB Portable SSD', category: 'computing', price: 99.99, description: 'Pocket-sized 1 TB USB-C SSD with read speeds up to 1050 MB/s and hardware encryption.' },
  { name: 'ClearView 1080p Webcam', category: 'computing', price: 54.99, description: 'Full HD webcam with autofocus, dual microphones and a physical privacy shutter.' },
  { name: 'RiseDesk Laptop Stand', category: 'computing', price: 39.0, description: 'Adjustable aluminium laptop stand for 11 to 17 inch laptops; folds flat for travel.' },
  { name: 'VoltPack 20000mAh Power Bank', category: 'mobile', price: 44.99, description: '20000 mAh power bank with 65 W USB-C output; charges most laptops and phones.' },
  { name: 'VoltCube 65W GaN Charger', category: 'mobile', price: 34.99, description: 'Compact 65 W three-port GaN wall charger (2x USB-C, 1x USB-A) with foldable prongs.' },
  { name: 'MagLink Wireless Charging Pad', category: 'mobile', price: 24.99, description: '15 W magnetic wireless charging pad with a 1.5 m braided cable.' },
  { name: 'ArmorShell Phone Case', category: 'mobile', price: 19.99, description: 'Shock-absorbing phone case with raised edges and MagSafe-compatible magnets.' },
  { name: 'BraidLine USB-C Cable (2m)', category: 'mobile', price: 12.99, description: '2 metre braided USB-C to USB-C cable rated for 100 W charging and 480 Mbps data.' },
  { name: 'TrailTrack Fitness Band', category: 'wearables', price: 69.0, description: 'Slim fitness band with heart-rate and sleep tracking, built-in GPS and 10-day battery life.' },
  { name: 'Orbit Smartwatch', category: 'wearables', price: 219.0, description: 'AMOLED smartwatch with ECG, SpO2, contactless payments and 5 ATM water resistance.' },
  { name: 'Orbit Sport Watch Band', category: 'wearables', price: 17.5, description: 'Breathable silicone replacement band for the Orbit Smartwatch, in three sizes.' },
  { name: 'HomeHub Smart Speaker', category: 'smart-home', price: 89.99, description: 'Voice-controlled smart speaker with room-filling sound and a built-in smart-home hub.' },
  { name: 'BrightBulb Smart LED (4-pack)', category: 'smart-home', price: 39.99, description: 'Four dimmable colour smart bulbs, E27 fitting, controllable by app or voice. No hub required.' },
  { name: 'SafeView Indoor Camera', category: 'smart-home', price: 45.0, description: '2K indoor security camera with night vision, motion alerts, two-way audio and local storage.' },
  { name: 'PlugSmart Wi-Fi Plug (2-pack)', category: 'smart-home', price: 22.0, description: 'Two Wi-Fi smart plugs with scheduling and energy monitoring.' },
  { name: 'ThermoSense Smart Thermostat', category: 'smart-home', price: 149.0, description: 'Learning thermostat with a room sensor, weekly schedules and energy reports.' },
  { name: 'BrewMate Pour-Over Kettle', category: 'home', price: 74.0, description: 'Electric gooseneck kettle with precise temperature control from 40 to 100 °C and a hold function.' },
  { name: 'PureAir Desk Purifier', category: 'home', price: 84.5, description: 'Compact HEPA air purifier for rooms up to 20 m², with a quiet night mode.' },
  { name: 'GlowLamp LED Desk Lamp', category: 'home', price: 42.0, description: 'Dimmable LED desk lamp with five colour temperatures and a USB-C charging port in the base.' },
  { name: 'CarryAll Tech Backpack', category: 'accessories', price: 68.0, description: 'Water-resistant 22 L backpack with a padded 16-inch laptop sleeve and a hidden anti-theft pocket.' },
];

const CARRIERS = ['UPS', 'FedEx', 'DHL', 'USPS'];
const HUBS = ['Memphis, TN', 'Louisville, KY', 'Dallas, TX', 'Chicago, IL', 'Reno, NV', 'Newark, NJ'];

// ---------------------------------------------------------------------------
// Order scenarios
// ---------------------------------------------------------------------------

type ShipmentState = Shipment['status'];

type OrderPlan = {
  userId: number;
  status: Order['status'];
  /** How long ago the order was placed. */
  placedAgo: number;
  /** Shipment stage, if a shipment exists at all. */
  shipment?: ShipmentState;
  /** How long ago it was delivered (for delivered orders). */
  deliveredAgo?: number;
  refund?: { status: RefundRequest['status']; reason: string; requestedAgo: number };
  itemCount?: number;
};

/**
 * The demo customer's orders are fixed so there is one of every situation the
 * agent has to handle. They are inserted first and get ids 1001-1010 in this order.
 */
const demoOrderPlans = (userId: number): OrderPlan[] => [
  /* 1001 */ { userId, status: 'pending', placedAgo: 2 * HOUR },
  /* 1002 */ { userId, status: 'processing', placedAgo: 20 * HOUR, shipment: 'label_created' },
  /* 1003 */ { userId, status: 'processing', placedAgo: 5 * DAY },
  /* 1004 */ { userId, status: 'shipped', placedAgo: 4 * DAY, shipment: 'in_transit' },
  /* 1005 */ { userId, status: 'shipped', placedAgo: 6 * DAY, shipment: 'out_for_delivery' },
  /* 1006 */ { userId, status: 'delivered', placedAgo: 9 * DAY, shipment: 'delivered', deliveredAgo: 5 * DAY },
  /* 1007 */ {
    userId,
    status: 'delivered',
    placedAgo: 25 * DAY,
    shipment: 'delivered',
    deliveredAgo: 20 * DAY,
    refund: { status: 'processed', reason: 'Item arrived with a cracked casing', requestedAgo: 18 * DAY },
  },
  /* 1008 */ { userId, status: 'delivered', placedAgo: 66 * DAY, shipment: 'delivered', deliveredAgo: 60 * DAY },
  /* 1009 */ {
    userId,
    status: 'cancelled',
    placedAgo: 10 * DAY,
    refund: { status: 'approved', reason: 'Order cancelled: Ordered by mistake', requestedAgo: 10 * DAY - HOUR },
  },
  /* 1010 */ {
    userId,
    status: 'delivered',
    placedAgo: 12 * DAY,
    shipment: 'delivered',
    deliveredAgo: 8 * DAY,
    refund: { status: 'pending', reason: 'Does not work with my laptop', requestedAgo: 2 * DAY },
  },
];

function randomOrderPlan(userId: number): OrderPlan {
  const status = faker.helpers.weightedArrayElement<Order['status']>([
    { value: 'delivered', weight: 50 },
    { value: 'shipped', weight: 18 },
    { value: 'processing', weight: 12 },
    { value: 'pending', weight: 8 },
    { value: 'cancelled', weight: 12 },
  ]);

  switch (status) {
    case 'pending':
      return { userId, status, placedAgo: faker.number.int({ min: 1, max: 30 }) * HOUR };
    case 'processing':
      return {
        userId,
        status,
        placedAgo: faker.number.int({ min: 6, max: 96 }) * HOUR,
        ...(faker.datatype.boolean() ? { shipment: 'label_created' as const } : {}),
      };
    case 'shipped':
      return {
        userId,
        status,
        placedAgo: faker.number.int({ min: 2, max: 8 }) * DAY,
        shipment: faker.helpers.weightedArrayElement<ShipmentState>([
          { value: 'in_transit', weight: 70 },
          { value: 'out_for_delivery', weight: 22 },
          { value: 'exception', weight: 8 },
        ]),
      };
    case 'delivered': {
      const deliveredAgo = faker.number.int({ min: 1, max: 80 }) * DAY;
      const refundStatus = faker.helpers.maybe(
        () => faker.helpers.arrayElement<RefundRequest['status']>(['pending', 'approved', 'rejected', 'processed']),
        { probability: 0.15 },
      );
      return {
        userId,
        status,
        placedAgo: deliveredAgo + faker.number.int({ min: 2, max: 6 }) * DAY,
        shipment: 'delivered',
        deliveredAgo,
        ...(refundStatus
          ? {
              refund: {
                status: refundStatus,
                reason: faker.helpers.arrayElement([
                  'Item stopped working after a few days',
                  'Not as described on the product page',
                  'Received the wrong colour',
                  'Changed my mind',
                  'Package arrived damaged',
                ]),
                requestedAgo: Math.max(HOUR, deliveredAgo - faker.number.int({ min: 1, max: 3 }) * DAY),
              },
            }
          : {}),
      };
    }
    case 'cancelled': {
      const placedAgo = faker.number.int({ min: 2, max: 70 }) * DAY;
      return {
        userId,
        status,
        placedAgo,
        refund: {
          status: placedAgo > 7 * DAY ? 'processed' : 'approved',
          reason: 'Order cancelled: Cancelled at customer request',
          requestedAgo: placedAgo - 2 * HOUR,
        },
      };
    }
  }
}

function buildShipment(orderId: number, plan: OrderPlan) {
  if (!plan.shipment) return null;

  const placedAt = now - plan.placedAgo;
  const events: ShipmentEvent[] = [];
  const add = (at: number, status: string, description: string, location: string | null) =>
    events.push({ status, description, location, timestamp: new Date(Math.min(at, now)).toISOString() });

  const origin = faker.helpers.arrayElement(HUBS);
  const labelAt = placedAt + Math.min(6 * HOUR, plan.placedAgo / 2);
  add(labelAt, 'label_created', 'Shipping label created', origin);

  const stage = plan.shipment;
  let shippedAt: number | null = null;
  let deliveredAt: number | null = null;

  if (stage !== 'label_created') {
    shippedAt = labelAt + 12 * HOUR;
    add(shippedAt, 'in_transit', 'Picked up by carrier', origin);
    add(shippedAt + 18 * HOUR, 'in_transit', 'Arrived at sorting facility', faker.helpers.arrayElement(HUBS));
  }
  if (stage === 'exception') {
    add(now - 6 * HOUR, 'exception', 'Delivery attempted: address could not be located', null);
  }
  if (stage === 'out_for_delivery') {
    add(now - 3 * HOUR, 'out_for_delivery', 'Out for delivery', null);
  }
  if (stage === 'delivered') {
    deliveredAt = now - (plan.deliveredAgo ?? DAY);
    add(deliveredAt - 5 * HOUR, 'out_for_delivery', 'Out for delivery', null);
    add(deliveredAt, 'delivered', 'Delivered: left at front door', null);
  }

  const estimatedDelivery =
    stage === 'delivered'
      ? deliveredAt
      : stage === 'out_for_delivery'
        ? now + 6 * HOUR
        : stage === 'in_transit'
          ? now + 2 * DAY
          : placedAt + 5 * DAY;

  return {
    orderId,
    carrier: faker.helpers.arrayElement(CARRIERS),
    trackingNumber: faker.string.alphanumeric({ length: 14, casing: 'upper' }),
    status: stage,
    events: events.sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
    estimatedDelivery: estimatedDelivery ? new Date(estimatedDelivery) : null,
    shippedAt: shippedAt ? new Date(shippedAt) : null,
    deliveredAt: deliveredAt ? new Date(deliveredAt) : null,
    createdAt: new Date(labelAt),
    updatedAt: new Date(deliveredAt ?? shippedAt ?? labelAt),
  };
}

// ---------------------------------------------------------------------------
// Sample conversations (so admin views and metrics have data before the agent exists)
// ---------------------------------------------------------------------------

type Turn = { user: string; assistant: string; intent: string; tools: string[]; sources?: string[] };

const SAMPLE_CONVERSATIONS: { title: string; escalated?: boolean; turns: Turn[] }[] = [
  {
    title: 'Where is my order?',
    turns: [
      { user: 'Hi, can you tell me where my order is?', assistant: 'Happy to help. Your most recent shipped order is in transit and is expected within two days. Would you like the tracking number?', intent: 'ORDER_TRACKING', tools: ['list_my_orders', 'track_shipment'] },
      { user: 'Yes please.', assistant: 'You can find the tracking number and the full delivery timeline on the order details page. Is there anything else I can help with?', intent: 'ORDER_TRACKING', tools: ['track_shipment'] },
    ],
  },
  {
    title: 'Refund policy question',
    turns: [
      { user: 'What is your refund policy?', assistant: 'You can request a refund within 30 days of delivery. Items should be in their original condition. Once approved, refunds are issued to the original payment method within 5 to 7 business days. [1]', intent: 'FAQ', tools: ['search_knowledge_base'], sources: ['refund-policy.pdf'] },
    ],
  },
  {
    title: 'Cancel an order',
    turns: [
      { user: 'I need to cancel the order I placed this morning.', assistant: 'I found your order and it has not shipped yet, so it can be cancelled for a full refund. Do you want me to go ahead?', intent: 'ORDER_CANCELLATION', tools: ['list_my_orders', 'check_cancellation'] },
      { user: 'Yes, cancel it.', assistant: 'Done. Your order has been cancelled and the refund has been approved. You should see it on your statement within 5 to 7 business days.', intent: 'ORDER_CANCELLATION', tools: ['cancel_order'] },
    ],
  },
  {
    title: 'Damaged item, very unhappy',
    escalated: true,
    turns: [
      { user: 'This is the second time my package has arrived damaged. This is unacceptable.', assistant: 'I am really sorry about that, especially since it has happened twice. I have opened a high-priority ticket and a member of our support team will contact you shortly.', intent: 'HUMAN_ESCALATION', tools: ['create_support_ticket', 'escalate_to_human'] },
    ],
  },
  {
    title: 'Refund status',
    turns: [
      { user: 'Has my refund gone through yet?', assistant: 'Your refund request is currently pending review. You will get an email as soon as it is approved.', intent: 'REFUND_STATUS', tools: ['check_refund_status'] },
    ],
  },
  {
    title: 'Product question',
    turns: [
      { user: 'Do the AeroBuds Pro work with wireless chargers?', assistant: 'Yes. The AeroBuds Pro case supports wireless charging, and the earbuds offer up to 30 hours of battery life with the case.', intent: 'PRODUCT_INFORMATION', tools: ['search_products'] },
    ],
  },
  {
    title: 'Shipping times',
    turns: [
      { user: 'How long does standard shipping take?', assistant: 'Standard shipping takes 3 to 5 business days after your order has been processed. Express shipping arrives in 1 to 2 business days. [1]', intent: 'FAQ', tools: ['search_knowledge_base'], sources: ['shipping-policy.pdf'] },
    ],
  },
  {
    title: 'Charged twice',
    escalated: true,
    turns: [
      { user: 'I think I was charged twice for the same order.', assistant: 'I can see why that is worrying. Billing corrections need a person to review them, so I have escalated this to our support team with the details.', intent: 'HUMAN_ESCALATION', tools: ['get_order_details', 'create_support_ticket', 'escalate_to_human'] },
    ],
  },
];

const TICKET_ISSUES = [
  'Package arrived with a damaged box and a scratched product',
  'Charged twice for the same order',
  'Wrong item delivered',
  'Tracking has not updated for a week',
  'Discount code was not applied at checkout',
  'Need to change the delivery address',
  'Missing accessory in the box',
  'Product stopped charging after two weeks',
  'Refund not received after 10 business days',
  'Cannot log in to my account',
];

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

async function reset() {
  // DELETE (not TRUNCATE ... CASCADE) so knowledge documents survive: their
  // uploaded_by reference is simply set to null when the users go.
  await db.delete(users);
  await db.delete(products);
  await db.delete(auditLogs);

  const restart: [string, number][] = [
    ['users', 1],
    ['products', 1],
    ['orders', 1001],
    ['order_items', 1],
    ['shipments', 1],
    ['refund_requests', 5001],
    ['support_tickets', 3001],
  ];
  for (const [table, start] of restart) {
    await db.execute(sql.raw(`ALTER TABLE "${table}" ALTER COLUMN "id" RESTART WITH ${start}`));
  }
}

async function seedUsers() {
  const [adminHash, demoHash, otherHash] = await Promise.all([
    hashPassword(DEMO_ACCOUNTS.admin.password),
    hashPassword(DEMO_ACCOUNTS.customer.password),
    hashPassword(DEMO_ACCOUNTS.otherCustomersPassword),
  ]);

  const others = Array.from({ length: 19 }, (_, index) => {
    const firstName = faker.person.firstName();
    const lastName = faker.person.lastName();
    return {
      name: `${firstName} ${lastName}`,
      email: `${firstName}.${lastName}${index + 1}@example.com`.toLowerCase().replace(/[^a-z0-9.@]/g, ''),
      passwordHash: otherHash,
      role: 'customer' as const,
      createdAt: ago(faker.number.int({ min: 90, max: 400 }) * DAY),
    };
  });

  return db
    .insert(users)
    .values([
      { name: 'Avery Admin', email: DEMO_ACCOUNTS.admin.email, passwordHash: adminHash, role: 'admin', createdAt: ago(400 * DAY) },
      { name: 'Dana Demo', email: DEMO_ACCOUNTS.customer.email, passwordHash: demoHash, role: 'customer', createdAt: ago(200 * DAY) },
      ...others,
    ])
    .returning();
}

async function seedOrders(plans: OrderPlan[], catalogue: (typeof products.$inferSelect)[]) {
  const addresses = new Map<number, string>();
  const addressFor = (userId: number) => {
    if (!addresses.has(userId)) {
      addresses.set(
        userId,
        `${faker.location.streetAddress()}, ${faker.location.city()}, ${faker.location.state({ abbreviated: true })} ${faker.location.zipCode('#####')}`,
      );
    }
    return addresses.get(userId)!;
  };

  let refundCount = 0;
  let shipmentCount = 0;

  // One at a time so ids follow plan order (the demo orders rely on that).
  for (const plan of plans) {
    const picked = faker.helpers.arrayElements(catalogue, plan.itemCount ?? faker.number.int({ min: 1, max: 3 }));
    const lines = picked.map((product) => ({
      productId: product.id,
      quantity: faker.helpers.weightedArrayElement([
        { value: 1, weight: 75 },
        { value: 2, weight: 20 },
        { value: 3, weight: 5 },
      ]),
      unitPrice: product.price,
    }));
    const total = cents(lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0));
    const placedAt = ago(plan.placedAgo);
    const lastChange = plan.deliveredAgo ?? (plan.status === 'pending' ? plan.placedAgo : plan.placedAgo / 2);

    const [order] = await db
      .insert(orders)
      .values({
        userId: plan.userId,
        status: plan.status,
        totalAmount: total,
        shippingAddress: addressFor(plan.userId),
        createdAt: placedAt,
        updatedAt: ago(lastChange),
      })
      .returning();
    if (!order) throw new Error('order insert returned no row');

    await db.insert(orderItems).values(lines.map((line) => ({ ...line, orderId: order.id })));

    const shipment = buildShipment(order.id, plan);
    if (shipment) {
      await db.insert(shipments).values(shipment);
      shipmentCount += 1;
    }

    if (plan.refund) {
      const requestedAt = ago(plan.refund.requestedAgo);
      await db.insert(refundRequests).values({
        orderId: order.id,
        userId: plan.userId,
        amount: total,
        reason: plan.refund.reason,
        status: plan.refund.status,
        createdAt: requestedAt,
        updatedAt: plan.refund.status === 'pending' ? requestedAt : ago(plan.refund.requestedAgo / 2),
      });
      refundCount += 1;
    }
  }
  return { orderCount: plans.length, shipmentCount, refundCount };
}

async function seedConversations(customerIds: number[], demoUserId: number) {
  let conversationCount = 0;
  let ticketCount = 0;

  // Three passes over the samples: the demo customer first, then other customers.
  for (let pass = 0; pass < 3; pass += 1) {
    for (const sample of SAMPLE_CONVERSATIONS) {
      const userId = pass === 0 ? demoUserId : faker.helpers.arrayElement(customerIds);
      const startedAgo = faker.number.int({ min: 1, max: 14 * 24 }) * HOUR;
      const escalationResolved = sample.escalated === true && pass > 0 && faker.datatype.boolean();

      const [conversation] = await db
        .insert(conversations)
        .values({
          userId,
          title: sample.title,
          status: sample.escalated && !escalationResolved ? 'escalated' : pass === 2 ? 'resolved' : 'active',
          createdAt: ago(startedAgo),
          updatedAt: ago(Math.max(0, startedAgo - sample.turns.length * 2 * 60_000)),
        })
        .returning();
      if (!conversation) throw new Error('conversation insert returned no row');
      conversationCount += 1;

      let cursor = now - startedAgo;
      for (const turn of sample.turns) {
        await db.insert(messages).values({ conversationId: conversation.id, role: 'user', content: turn.user, createdAt: new Date(cursor) });

        const latencyMs = faker.number.int({ min: 900, max: 5200 });
        const usage = {
          promptTokens: faker.number.int({ min: 600, max: 2400 }),
          completionTokens: faker.number.int({ min: 40, max: 260 }),
        };
        cursor += latencyMs + 1000;

        const metadata: MessageMetadata = {
          intent: turn.intent,
          confidence: faker.number.float({ min: 0.78, max: 0.99, fractionDigits: 2 }),
          toolsUsed: turn.tools,
          usage,
          latencyMs,
          ...(turn.sources
            ? { sources: turn.sources.map((filename) => ({ documentId: faker.string.uuid(), filename, page: 1, chunkIndex: 0 })) }
            : {}),
        };
        const [reply] = await db
          .insert(messages)
          .values({ conversationId: conversation.id, role: 'assistant', content: turn.assistant, metadata, createdAt: new Date(cursor) })
          .returning();

        await db.insert(agentRuns).values({
          conversationId: conversation.id,
          messageId: reply?.id ?? null,
          intent: turn.intent,
          toolsUsed: turn.tools,
          promptTokens: usage.promptTokens,
          completionTokens: usage.completionTokens,
          latencyMs,
          escalated: turn.intent === 'HUMAN_ESCALATION',
          createdAt: new Date(cursor),
        });
        cursor += faker.number.int({ min: 20, max: 90 }) * 1000;
      }

      if (sample.escalated) {
        await db.insert(supportTickets).values({
          userId,
          conversationId: conversation.id,
          issue: sample.turns[0]?.user ?? sample.title,
          priority: 'high',
          status: escalationResolved ? 'resolved' : 'open',
          source: 'agent',
          resolvedAt: escalationResolved ? ago(startedAgo / 3) : null,
          createdAt: ago(startedAgo),
          updatedAt: ago(escalationResolved ? startedAgo / 3 : startedAgo),
        });
        ticketCount += 1;
      }
    }
  }
  return { conversationCount, ticketCount };
}

async function seedManualTickets(customerIds: number[], demoUserId: number) {
  const rows = TICKET_ISSUES.map((issue, index) => {
    const createdAgo = faker.number.int({ min: 6, max: 20 * 24 }) * HOUR;
    const status = faker.helpers.weightedArrayElement<SupportTicket['status']>([
      { value: 'open', weight: 30 },
      { value: 'in_progress', weight: 20 },
      { value: 'resolved', weight: 35 },
      { value: 'closed', weight: 15 },
    ]);
    const done = status === 'resolved' || status === 'closed';
    const resolvedAgo = done ? createdAgo * faker.number.float({ min: 0.1, max: 0.8 }) : null;
    return {
      userId: index < 2 ? demoUserId : faker.helpers.arrayElement(customerIds),
      issue,
      priority: faker.helpers.arrayElement<SupportTicket['priority']>(['low', 'medium', 'medium', 'high', 'urgent']),
      status,
      source: 'manual' as const,
      resolvedAt: resolvedAgo ? ago(resolvedAgo) : null,
      createdAt: ago(createdAgo),
      updatedAt: ago(resolvedAgo ?? createdAgo),
    };
  });
  await db.insert(supportTickets).values(rows);
  return rows.length;
}

async function main() {
  await reset();

  const seededUsers = await seedUsers();
  const demoUser = seededUsers.find((user) => user.email === DEMO_ACCOUNTS.customer.email);
  if (!demoUser) throw new Error('demo user missing');
  const customerIds = seededUsers.filter((user) => user.role === 'customer').map((user) => user.id);
  const otherCustomerIds = customerIds.filter((id) => id !== demoUser.id);

  const catalogue = await db
    .insert(products)
    .values(CATALOGUE.map((product) => ({ ...product, stock: faker.number.int({ min: 0, max: 180 }) })))
    .returning();

  const plans = [
    ...demoOrderPlans(demoUser.id),
    ...Array.from({ length: 90 }, () => randomOrderPlan(faker.helpers.arrayElement(otherCustomerIds))),
  ];
  const orderStats = await seedOrders(plans, catalogue);
  const conversationStats = await seedConversations(otherCustomerIds, demoUser.id);
  const manualTickets = await seedManualTickets(otherCustomerIds, demoUser.id);

  console.log(
    [
      'Seed complete:',
      `  users          ${seededUsers.length} (1 admin, ${customerIds.length} customers)`,
      `  products       ${catalogue.length}`,
      `  orders         ${orderStats.orderCount} (${orderStats.shipmentCount} shipments, ${orderStats.refundCount} refunds)`,
      `  conversations  ${conversationStats.conversationCount}`,
      `  tickets        ${conversationStats.ticketCount + manualTickets}`,
      '',
      'Demo logins:',
      `  admin     ${DEMO_ACCOUNTS.admin.email} / ${DEMO_ACCOUNTS.admin.password}`,
      `  customer  ${DEMO_ACCOUNTS.customer.email} / ${DEMO_ACCOUNTS.customer.password}   (orders #1001-#1010)`,
      `  others    <any seeded customer email> / ${DEMO_ACCOUNTS.otherCustomersPassword}`,
    ].join('\n'),
  );
}

try {
  await main();
} finally {
  await pool.end();
}
