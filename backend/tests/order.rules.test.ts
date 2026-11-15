import { describe, expect, it } from 'vitest';
import { evaluateCancellation, evaluateRefund } from '../src/services/order.rules.js';

const now = new Date('2026-06-15T12:00:00Z');
const hoursBefore = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
const options = { now, windowHours: 48 };

const order = (status: 'pending' | 'processing' | 'shipped' | 'delivered' | 'cancelled', placedHoursAgo = 1) => ({
  id: 1001,
  status,
  totalAmount: 80,
  createdAt: hoursBefore(placedHoursAgo),
  updatedAt: hoursBefore(placedHoursAgo),
});

describe('evaluateCancellation', () => {
  it('allows a recent unshipped order and quotes the full refund', () => {
    const result = evaluateCancellation(order('pending'), null, options);
    expect(result).toMatchObject({ eligible: true, code: 'ELIGIBLE', refundAmount: 80 });
    expect(result.cancellableUntil).toBe(new Date(hoursBefore(1).getTime() + 48 * 3_600_000).toISOString());
  });

  it('allows an order whose label exists but has not been picked up', () => {
    expect(evaluateCancellation(order('processing'), { status: 'label_created' }, options).eligible).toBe(true);
  });

  it.each([
    ['cancelled', 'ALREADY_CANCELLED'],
    ['delivered', 'ALREADY_DELIVERED'],
    ['shipped', 'ALREADY_SHIPPED'],
  ] as const)('refuses a %s order', (status, code) => {
    expect(evaluateCancellation(order(status), null, options)).toMatchObject({ eligible: false, code, refundAmount: null });
  });

  it('refuses when the carrier already has the parcel, even if the order status lags behind', () => {
    expect(evaluateCancellation(order('processing'), { status: 'in_transit' }, options).code).toBe('ALREADY_SHIPPED');
  });

  it('refuses once the cancellation window has passed', () => {
    expect(evaluateCancellation(order('processing', 49), null, options).code).toBe('WINDOW_EXPIRED');
    expect(evaluateCancellation(order('processing', 47), null, options).eligible).toBe(true);
  });
});

describe('evaluateRefund', () => {
  const refundOptions = { now, windowDays: 30 };

  it('allows a recently delivered order', () => {
    expect(evaluateRefund(order('delivered'), { deliveredAt: hoursBefore(24) }, [], refundOptions).eligible).toBe(true);
  });

  it('refuses orders that are not delivered', () => {
    expect(evaluateRefund(order('shipped'), null, [], refundOptions).code).toBe('NOT_DELIVERED');
    expect(evaluateRefund(order('cancelled'), null, [], refundOptions).code).toBe('ORDER_CANCELLED');
  });

  it('refuses after the refund window', () => {
    const result = evaluateRefund(order('delivered'), { deliveredAt: hoursBefore(31 * 24) }, [], refundOptions);
    expect(result.code).toBe('WINDOW_EXPIRED');
  });

  it('refuses a second refund but allows a new one after a rejection', () => {
    const delivered = { deliveredAt: hoursBefore(24) };
    expect(evaluateRefund(order('delivered'), delivered, [{ id: 5001, status: 'pending' }], refundOptions)).toMatchObject({
      code: 'REFUND_ALREADY_EXISTS',
      existingRefundId: 5001,
    });
    expect(evaluateRefund(order('delivered'), delivered, [{ id: 5001, status: 'rejected' }], refundOptions).eligible).toBe(true);
  });
});
