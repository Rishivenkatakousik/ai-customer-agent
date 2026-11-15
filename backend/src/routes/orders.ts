import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { idempotent } from '../middleware/idempotency.js';
import * as orderService from '../services/order.service.js';
import { getActor, paginated } from '../utils/http.js';
import { parse } from '../utils/validate.js';
import { idParams } from '../validators/common.js';
import { cancelOrderBody, listOrdersQuery } from '../validators/orders.js';

export const ordersRouter = Router();

ordersRouter.use(authenticate);

ordersRouter.get('/', async (req, res) => {
  const query = parse(listOrdersQuery, req.query);
  res.json(paginated(await orderService.listOrders(getActor(req), query), query));
});

ordersRouter.get('/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await orderService.getOrder(getActor(req), id) });
});

ordersRouter.get('/:id/tracking', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await orderService.getTracking(getActor(req), id) });
});

ordersRouter.get('/:id/cancellation-eligibility', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await orderService.getCancellationEligibility(getActor(req), id) });
});

ordersRouter.post('/:id/cancel', idempotent, async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(cancelOrderBody, req.body ?? {});
  res.json({ data: await orderService.cancelOrder(getActor(req), id, body) });
});
