import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { env } from '../config/env.js';
import { db, type DbOrTx } from '../db/index.js';
import {
  orderItems,
  orders,
  products,
  refundRequests,
  shipments,
  type Order,
  type RefundRequest,
  type Shipment,
} from '../db/schema.js';
import { isAdmin, type Actor } from '../types/actor.js';
import { ConflictError, NotFoundError } from '../utils/errors.js';
import { offsetOf, type Page } from '../utils/http.js';
import type { CancelOrderInput, ListOrdersQuery } from '../validators/orders.js';
import { recordAudit } from './audit.service.js';
import { evaluateCancellation, type CancellationEligibility } from './order.rules.js';

export type OrderItemView = { productId: number; name: string; quantity: number; unitPrice: number };
export type OrderSummary = Order & { items: OrderItemView[] };
export type ShipmentView = Pick<
  Shipment,
  'carrier' | 'trackingNumber' | 'status' | 'estimatedDelivery' | 'shippedAt' | 'deliveredAt' | 'events'
>;
export type OrderDetail = OrderSummary & { shipment: ShipmentView | null };
export type TrackingView = {
  orderId: number;
  orderStatus: Order['status'];
  /** One plain-language sentence describing where the order is. */
  summary: string;
  shipment: ShipmentView | null;
};

// ---- Shared lookups (also used by the refund service) ------------------------

/**
 * Loads an order the actor is allowed to see. A missing order and someone else's
 * order both produce the same 404. With `lock`, the row is locked for the rest of
 * the transaction so concurrent cancel/refund requests run one after another.
 */
export async function findOwnedOrder(
  executor: DbOrTx,
  actor: Actor,
  orderId: number,
  options: { lock?: boolean } = {},
): Promise<Order> {
  const query = executor.select().from(orders).where(eq(orders.id, orderId));
  const [order] = options.lock ? await query.for('update') : await query;

  if (!order || (order.userId !== actor.userId && !isAdmin(actor))) throw new NotFoundError('Order');
  return order;
}

export async function findShipment(executor: DbOrTx, orderId: number): Promise<Shipment | null> {
  const [shipment] = await executor.select().from(shipments).where(eq(shipments.orderId, orderId));
  return shipment ?? null;
}

async function itemsByOrder(executor: DbOrTx, orderIds: number[]): Promise<Map<number, OrderItemView[]>> {
  const grouped = new Map<number, OrderItemView[]>();
  if (orderIds.length === 0) return grouped;

  const rows = await executor
    .select({
      orderId: orderItems.orderId,
      productId: orderItems.productId,
      name: products.name,
      quantity: orderItems.quantity,
      unitPrice: orderItems.unitPrice,
    })
    .from(orderItems)
    .innerJoin(products, eq(products.id, orderItems.productId))
    .where(inArray(orderItems.orderId, orderIds))
    .orderBy(orderItems.id);

  for (const { orderId, ...item } of rows) {
    const list = grouped.get(orderId) ?? [];
    list.push(item);
    grouped.set(orderId, list);
  }
  return grouped;
}

const toShipmentView = (shipment: Shipment): ShipmentView => ({
  carrier: shipment.carrier,
  trackingNumber: shipment.trackingNumber,
  status: shipment.status,
  estimatedDelivery: shipment.estimatedDelivery,
  shippedAt: shipment.shippedAt,
  deliveredAt: shipment.deliveredAt,
  events: shipment.events,
});

// ---- Queries -----------------------------------------------------------------

/** The actor's own orders, newest first. (Admins browse other customers via /api/admin.) */
export async function listOrders(actor: Actor, query: ListOrdersQuery): Promise<Page<OrderSummary>> {
  const where = and(eq(orders.userId, actor.userId), query.status ? eq(orders.status, query.status) : undefined);

  const [rows, total] = await Promise.all([
    db
      .select()
      .from(orders)
      .where(where)
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(query.limit)
      .offset(offsetOf(query)),
    db.$count(orders, where),
  ]);

  const items = await itemsByOrder(db, rows.map((order) => order.id));
  return { items: rows.map((order) => ({ ...order, items: items.get(order.id) ?? [] })), total };
}

export async function getOrder(actor: Actor, orderId: number): Promise<OrderDetail> {
  const order = await findOwnedOrder(db, actor, orderId);
  const [items, shipment] = await Promise.all([itemsByOrder(db, [order.id]), findShipment(db, order.id)]);
  return { ...order, items: items.get(order.id) ?? [], shipment: shipment ? toShipmentView(shipment) : null };
}

function describeTracking(order: Order, shipment: Shipment | null): string {
  const date = (value: Date | null) => (value ? value.toISOString().slice(0, 10) : null);

  if (order.status === 'cancelled') return 'This order was cancelled and will not be shipped.';
  if (!shipment || shipment.status === 'label_created') {
    return order.status === 'pending'
      ? 'The order has been received and is waiting to be processed. It has not shipped yet.'
      : 'The order is being prepared and has not been handed to the carrier yet.';
  }

  const eta = date(shipment.estimatedDelivery);
  switch (shipment.status) {
    case 'in_transit':
      return `The order is in transit with ${shipment.carrier}${eta ? ` and is expected on ${eta}` : ''}.`;
    case 'out_for_delivery':
      return `The order is out for delivery with ${shipment.carrier} today.`;
    case 'delivered':
      return `The order was delivered${shipment.deliveredAt ? ` on ${date(shipment.deliveredAt)}` : ''}.`;
    case 'exception':
      return `${shipment.carrier} reported a delivery problem with this shipment. Support can help resolve it.`;
    case 'cancelled':
      return 'The shipment was cancelled.';
  }
}

export async function getTracking(actor: Actor, orderId: number): Promise<TrackingView> {
  const order = await findOwnedOrder(db, actor, orderId);
  const shipment = await findShipment(db, order.id);
  return {
    orderId: order.id,
    orderStatus: order.status,
    summary: describeTracking(order, shipment),
    shipment: shipment ? toShipmentView(shipment) : null,
  };
}

const cancellationOptions = () => ({ now: new Date(), windowHours: env.CANCELLATION_WINDOW_HOURS });

export async function getCancellationEligibility(actor: Actor, orderId: number): Promise<CancellationEligibility> {
  const order = await findOwnedOrder(db, actor, orderId);
  const shipment = await findShipment(db, order.id);
  return evaluateCancellation(order, shipment, cancellationOptions());
}

// ---- Mutations ---------------------------------------------------------------

/**
 * Cancels an order: one transaction that re-checks eligibility under a row lock,
 * marks the order cancelled, returns the items to stock, voids the shipping label,
 * opens the refund and writes the audit record. Either all of it happens or none.
 */
export async function cancelOrder(
  actor: Actor,
  orderId: number,
  input: CancelOrderInput,
): Promise<{ order: Order; refund: RefundRequest }> {
  return db.transaction(async (tx) => {
    const order = await findOwnedOrder(tx, actor, orderId, { lock: true });
    const shipment = await findShipment(tx, order.id);

    // Never trust an earlier eligibility answer: the order may have shipped since.
    const eligibility = evaluateCancellation(order, shipment, cancellationOptions());
    if (!eligibility.eligible) {
      throw new ConflictError('ORDER_NOT_CANCELLABLE', eligibility.reason, eligibility);
    }

    const [cancelled] = await tx.update(orders).set({ status: 'cancelled' }).where(eq(orders.id, order.id)).returning();
    if (!cancelled) throw new NotFoundError('Order');

    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    for (const item of items) {
      await tx
        .update(products)
        .set({ stock: sql`${products.stock} + ${item.quantity}` })
        .where(eq(products.id, item.productId));
    }

    if (shipment) {
      await tx
        .update(shipments)
        .set({
          status: 'cancelled',
          events: [
            ...shipment.events,
            {
              status: 'cancelled',
              description: 'Shipment cancelled before pickup',
              location: null,
              timestamp: new Date().toISOString(),
            },
          ],
        })
        .where(eq(shipments.id, shipment.id));
    }

    // Nothing left the warehouse, so the refund needs no review.
    const [refund] = await tx
      .insert(refundRequests)
      .values({
        orderId: order.id,
        userId: order.userId,
        amount: order.totalAmount,
        reason: `Order cancelled: ${input.reason}`,
        status: 'approved',
      })
      .returning();
    if (!refund) throw new Error('refund insert returned no row');

    await recordAudit(tx, actor, {
      action: 'order.cancel',
      entity: 'order',
      entityId: order.id,
      payload: { reason: input.reason, previousStatus: order.status, refundId: refund.id, refundAmount: refund.amount },
    });

    return { order: cancelled, refund };
  });
}
