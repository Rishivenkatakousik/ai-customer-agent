import type { Order, RefundRequest, Shipment } from '../db/schema.js';

/**
 * Pure business rules for orders. No database access, so they are easy to test
 * and the "can this be cancelled?" answer is the same for the UI, the AI agent
 * and the cancel operation itself.
 */

export type CancellationCode =
  | 'ELIGIBLE'
  | 'ALREADY_CANCELLED'
  | 'ALREADY_DELIVERED'
  | 'ALREADY_SHIPPED'
  | 'WINDOW_EXPIRED';

export type CancellationEligibility = {
  orderId: number;
  eligible: boolean;
  code: CancellationCode;
  reason: string;
  orderStatus: Order['status'];
  /** What the customer gets back if they cancel now. */
  refundAmount: number | null;
  cancellableUntil: string | null;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const IN_CARRIER_HANDS: Shipment['status'][] = ['in_transit', 'out_for_delivery', 'delivered', 'exception'];

export function evaluateCancellation(
  order: Pick<Order, 'id' | 'status' | 'totalAmount' | 'createdAt'>,
  shipment: Pick<Shipment, 'status'> | null | undefined,
  options: { now: Date; windowHours: number },
): CancellationEligibility {
  const deadline = new Date(order.createdAt.getTime() + options.windowHours * HOUR_MS);
  const base = { orderId: order.id, orderStatus: order.status };
  const no = (code: CancellationCode, reason: string): CancellationEligibility => ({
    ...base,
    eligible: false,
    code,
    reason,
    refundAmount: null,
    cancellableUntil: null,
  });

  if (order.status === 'cancelled') return no('ALREADY_CANCELLED', 'This order has already been cancelled.');
  if (order.status === 'delivered') {
    return no('ALREADY_DELIVERED', 'This order has already been delivered. You can request a refund instead.');
  }
  if (order.status === 'shipped' || (shipment && IN_CARRIER_HANDS.includes(shipment.status))) {
    return no(
      'ALREADY_SHIPPED',
      'This order has already shipped and can no longer be cancelled. You can request a refund once it arrives.',
    );
  }
  if (options.now.getTime() > deadline.getTime()) {
    return no(
      'WINDOW_EXPIRED',
      `Orders can only be cancelled within ${options.windowHours} hours of purchase, and that window has passed.`,
    );
  }

  return {
    ...base,
    eligible: true,
    code: 'ELIGIBLE',
    reason: 'This order has not shipped yet and can be cancelled for a full refund.',
    refundAmount: order.totalAmount,
    cancellableUntil: deadline.toISOString(),
  };
}

export type RefundCode =
  | 'ELIGIBLE'
  | 'NOT_DELIVERED'
  | 'ORDER_CANCELLED'
  | 'WINDOW_EXPIRED'
  | 'REFUND_ALREADY_EXISTS';

export type RefundEligibility = { eligible: boolean; code: RefundCode; reason: string; existingRefundId?: number };

export function evaluateRefund(
  order: Pick<Order, 'status' | 'updatedAt'>,
  shipment: Pick<Shipment, 'deliveredAt'> | null | undefined,
  existingRefunds: Pick<RefundRequest, 'id' | 'status'>[],
  options: { now: Date; windowDays: number },
): RefundEligibility {
  const active = existingRefunds.find((refund) => refund.status !== 'rejected');
  if (active) {
    return {
      eligible: false,
      code: 'REFUND_ALREADY_EXISTS',
      reason: `A refund request (#${active.id}) already exists for this order.`,
      existingRefundId: active.id,
    };
  }
  if (order.status === 'cancelled') {
    return { eligible: false, code: 'ORDER_CANCELLED', reason: 'This order was cancelled; cancelled orders are refunded automatically.' };
  }
  if (order.status !== 'delivered') {
    return {
      eligible: false,
      code: 'NOT_DELIVERED',
      reason: 'Refunds can be requested once an order has been delivered. An order that has not shipped can be cancelled instead.',
    };
  }

  const deliveredAt = shipment?.deliveredAt ?? order.updatedAt;
  if (options.now.getTime() > deliveredAt.getTime() + options.windowDays * DAY_MS) {
    return {
      eligible: false,
      code: 'WINDOW_EXPIRED',
      reason: `Refunds must be requested within ${options.windowDays} days of delivery, and that window has passed.`,
    };
  }
  return { eligible: true, code: 'ELIGIBLE', reason: 'This order is eligible for a refund.' };
}
