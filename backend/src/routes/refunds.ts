import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { idempotent } from '../middleware/idempotency.js';
import * as refundService from '../services/refund.service.js';
import { getActor } from '../utils/http.js';
import { parse } from '../utils/validate.js';
import { idParams } from '../validators/common.js';
import { createRefundBody, listRefundsQuery } from '../validators/refunds.js';

export const refundsRouter = Router();

refundsRouter.use(authenticate);

refundsRouter.get('/', async (req, res) => {
  const query = parse(listRefundsQuery, req.query);
  res.json({ data: await refundService.listRefunds(getActor(req), query) });
});

refundsRouter.get('/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await refundService.getRefund(getActor(req), id) });
});

refundsRouter.post('/', idempotent, async (req, res) => {
  const body = parse(createRefundBody, req.body);
  res.status(201).json({ data: await refundService.createRefund(getActor(req), body) });
});
