import { and, desc, eq } from 'drizzle-orm';
import { env } from '../config/env.js';
import { db } from '../db/index.js';
import { refundRequests, type RefundRequest } from '../db/schema.js';
import { isAdmin, type Actor } from '../types/actor.js';
import { BadRequestError, ConflictError, NotFoundError } from '../utils/errors.js';
import type { CreateRefundInput, ListRefundsQuery, UpdateRefundInput } from '../validators/refunds.js';
import { recordAudit } from './audit.service.js';
import { evaluateRefund } from './order.rules.js';
import { findOwnedOrder, findShipment } from './order.service.js';

/** The actor's own refund requests, newest first, optionally for one order. */
export async function listRefunds(actor: Actor, query: ListRefundsQuery): Promise<RefundRequest[]> {
  return db
    .select()
    .from(refundRequests)
    .where(
      and(
        eq(refundRequests.userId, actor.userId),
        query.orderId ? eq(refundRequests.orderId, query.orderId) : undefined,
      ),
    )
    .orderBy(desc(refundRequests.createdAt), desc(refundRequests.id));
}

export async function getRefund(actor: Actor, refundId: number): Promise<RefundRequest> {
  const [refund] = await db.select().from(refundRequests).where(eq(refundRequests.id, refundId));
  if (!refund || (refund.userId !== actor.userId && !isAdmin(actor))) throw new NotFoundError('Refund');
  return refund;
}

/** Opens a refund request for a delivered order. Starts as `pending` until an admin reviews it. */
export async function createRefund(actor: Actor, input: CreateRefundInput): Promise<RefundRequest> {
  return db.transaction(async (tx) => {
    // The order lock makes two simultaneous requests for the same order run in sequence,
    // so the second one sees the first one's refund and is rejected.
    const order = await findOwnedOrder(tx, actor, input.orderId, { lock: true });
    const [shipment, existing] = await Promise.all([
      findShipment(tx, order.id),
      tx.select().from(refundRequests).where(eq(refundRequests.orderId, order.id)),
    ]);

    const eligibility = evaluateRefund(order, shipment, existing, { now: new Date(), windowDays: env.REFUND_WINDOW_DAYS });
    if (!eligibility.eligible) {
      throw new ConflictError(
        eligibility.code === 'REFUND_ALREADY_EXISTS' ? 'REFUND_ALREADY_EXISTS' : 'ORDER_NOT_REFUNDABLE',
        eligibility.reason,
        eligibility,
      );
    }

    const amount = input.amount ?? order.totalAmount;
    if (amount > order.totalAmount) {
      throw new BadRequestError('REFUND_EXCEEDS_TOTAL', `The refund amount cannot exceed the order total of ${order.totalAmount.toFixed(2)}.`);
    }

    const [refund] = await tx
      .insert(refundRequests)
      .values({ orderId: order.id, userId: order.userId, amount, reason: input.reason, status: 'pending' })
      .returning();
    if (!refund) throw new Error('refund insert returned no row');

    await recordAudit(tx, actor, {
      action: 'refund.request',
      entity: 'refund',
      entityId: refund.id,
      payload: { orderId: order.id, amount, reason: input.reason },
    });
    return refund;
  });
}

const ALLOWED_TRANSITIONS: Record<RefundRequest['status'], RefundRequest['status'][]> = {
  pending: ['approved', 'rejected'],
  approved: ['processed'],
  rejected: [],
  processed: [],
};

/** Admin review: pending -> approved | rejected, approved -> processed. */
export async function updateRefundStatus(actor: Actor, refundId: number, input: UpdateRefundInput): Promise<RefundRequest> {
  return db.transaction(async (tx) => {
    const [refund] = await tx.select().from(refundRequests).where(eq(refundRequests.id, refundId)).for('update');
    if (!refund) throw new NotFoundError('Refund');

    if (!ALLOWED_TRANSITIONS[refund.status].includes(input.status)) {
      throw new ConflictError('INVALID_REFUND_TRANSITION', `A ${refund.status} refund cannot be changed to ${input.status}.`);
    }

    const [updated] = await tx
      .update(refundRequests)
      .set({ status: input.status })
      .where(eq(refundRequests.id, refund.id))
      .returning();
    if (!updated) throw new NotFoundError('Refund');

    await recordAudit(tx, actor, {
      action: 'refund.update_status',
      entity: 'refund',
      entityId: refund.id,
      payload: { from: refund.status, to: input.status },
    });
    return updated;
  });
}
