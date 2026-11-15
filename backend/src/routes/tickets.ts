import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { requireAdmin } from '../middleware/requireRole.js';
import * as ticketService from '../services/ticket.service.js';
import { getActor, paginated } from '../utils/http.js';
import { parse } from '../utils/validate.js';
import { idParams } from '../validators/common.js';
import { createTicketBody, listTicketsQuery, updateTicketBody } from '../validators/tickets.js';

export const ticketsRouter = Router();

ticketsRouter.use(authenticate);

ticketsRouter.post('/', async (req, res) => {
  const body = parse(createTicketBody, req.body);
  res.status(201).json({ data: await ticketService.createTicket(getActor(req), body) });
});

/** Customers get their own tickets; admins get all of them (filter with ?unresolved=true etc.). */
ticketsRouter.get('/', async (req, res) => {
  const query = parse(listTicketsQuery, req.query);
  res.json(paginated(await ticketService.listTickets(getActor(req), query), query));
});

ticketsRouter.get('/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await ticketService.getTicket(getActor(req), id) });
});

ticketsRouter.patch('/:id', requireAdmin, async (req, res) => {
  const { id } = parse(idParams, req.params);
  const body = parse(updateTicketBody, req.body);
  res.json({ data: await ticketService.updateTicket(getActor(req), id, body) });
});
