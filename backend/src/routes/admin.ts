import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/requireRole.js';
import * as adminService from '../services/admin.service.js';
import * as refundService from '../services/refund.service.js';
import { getActor, paginated } from '../utils/http.js';
import { parse } from '../utils/validate.js';
import { adminConversationsQuery, adminCustomersQuery, metricsQuery } from '../validators/admin.js';
import { idParams, uuidParams } from '../validators/common.js';
import { updateRefundBody } from '../validators/refunds.js';

/**
 * Dashboard read models and admin-only actions.
 * Tickets are managed through /api/tickets and documents through /api/knowledge.
 */
export const adminRouter = Router();

adminRouter.use(authenticate, requireAdmin);

adminRouter.get('/conversations', async (req, res) => {
  const query = parse(adminConversationsQuery, req.query);
  res.json(paginated(await adminService.listConversations(query), query));
});

adminRouter.get('/conversations/:id', async (req, res) => {
  const { id } = parse(uuidParams, req.params);
  res.json({ data: await adminService.getConversation(id) });
});

adminRouter.get('/customers', async (req, res) => {
  const query = parse(adminCustomersQuery, req.query);
  res.json(paginated(await adminService.listCustomers(query), query));
});

adminRouter.get('/customers/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await adminService.getCustomer(id) });
});

adminRouter.get('/metrics', async (req, res) => {
  res.json({ data: await adminService.getMetrics(parse(metricsQuery, req.query)) });
});

adminRouter.patch('/refunds/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(updateRefundBody, req.body);
  res.json({ data: await refundService.updateRefundStatus(getActor(req), id, body) });
});
