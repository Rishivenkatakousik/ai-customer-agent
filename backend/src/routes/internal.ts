import { Router } from 'express';
import { idempotent } from '../middleware/idempotency.js';
import { requireDelegatedUser, requireService } from '../middleware/internalAuth.js';
import * as conversationService from '../services/conversation.service.js';
import * as knowledgeService from '../services/knowledge.service.js';
import * as orderService from '../services/order.service.js';
import * as productService from '../services/product.service.js';
import * as refundService from '../services/refund.service.js';
import * as ticketService from '../services/ticket.service.js';
import { getActor, paginated } from '../utils/http.js';
import { parse } from '../utils/validate.js';
import { idParams, uuidParams } from '../validators/common.js';
import { escalateBody } from '../validators/conversations.js';
import { documentStatusBody } from '../validators/knowledge.js';
import { cancelOrderBody, listOrdersQuery } from '../validators/orders.js';
import { listProductsQuery } from '../validators/products.js';
import { listRefundsQuery } from '../validators/refunds.js';
import { createTicketBody } from '../validators/tickets.js';

/**
 * /internal/v1 — the only way the AI service touches business data.
 *
 * Every route needs the service token. Routes that act for a customer also need
 * the delegated user token, and then run through exactly the same services (and
 * ownership checks) as the public API. This router must not be exposed publicly.
 */
export const internalRouter = Router();

internalRouter.use(requireService);

// ---- Service-level (no customer involved) ----------------------------------------

/** Ingestion progress for a knowledge document. */
internalRouter.patch('/knowledge/documents/:id/status', async (req, res) => {
  const { id } = parse(uuidParams, req.params);
  res.json({ data: await knowledgeService.updateProcessingStatus(id, parse(documentStatusBody, req.body)) });
});

internalRouter.get('/knowledge/documents/:id', async (req, res) => {
  const { id } = parse(uuidParams, req.params);
  res.json({ data: await knowledgeService.getDocument(id) });
});

// ---- On behalf of a customer (agent tools) ----------------------------------------

const asCustomer = Router();
asCustomer.use(requireDelegatedUser);

asCustomer.get('/orders', async (req, res) => {
  const query = parse(listOrdersQuery, req.query);
  res.json(paginated(await orderService.listOrders(getActor(req), query), query));
});

asCustomer.get('/orders/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await orderService.getOrder(getActor(req), id) });
});

asCustomer.get('/orders/:id/tracking', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await orderService.getTracking(getActor(req), id) });
});

asCustomer.get('/orders/:id/cancellation-eligibility', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await orderService.getCancellationEligibility(getActor(req), id) });
});

asCustomer.post('/orders/:id/cancel', idempotent, async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(cancelOrderBody, req.body ?? {});
  res.json({ data: await orderService.cancelOrder(getActor(req), id, body) });
});

asCustomer.get('/refunds', async (req, res) => {
  const query = parse(listRefundsQuery, req.query);
  res.json({ data: await refundService.listRefunds(getActor(req), query) });
});

asCustomer.get('/refunds/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await refundService.getRefund(getActor(req), id) });
});

asCustomer.post('/tickets', async (req, res) => {
  const body = parse(createTicketBody, req.body);
  res.status(201).json({ data: await ticketService.createTicket(getActor(req), body) });
});

asCustomer.post('/conversations/:id/escalate', async (req, res) => {
  const { id } = parse(uuidParams, req.params);
  const body = parse(escalateBody, req.body ?? {});
  res.json({ data: await conversationService.escalateConversation(getActor(req), id, body) });
});

asCustomer.get('/products', async (req, res) => {
  const query = parse(listProductsQuery, req.query);
  res.json(paginated(await productService.listProducts(query), query));
});

asCustomer.get('/products/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await productService.getProduct(id) });
});

internalRouter.use(asCustomer);
