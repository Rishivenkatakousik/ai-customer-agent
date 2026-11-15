import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import * as conversationService from '../services/conversation.service.js';
import { getActor, paginated } from '../utils/http.js';
import { parse } from '../utils/validate.js';
import { paginationQuery, uuidParams } from '../validators/common.js';

/** Read side of conversations. Sending messages lives in routes/chat.ts (Milestone 3). */
export const conversationsRouter = Router();

conversationsRouter.use(authenticate);

conversationsRouter.get('/', async (req, res) => {
  const query = parse(paginationQuery, req.query);
  res.json(paginated(await conversationService.listConversations(getActor(req), query), query));
});

conversationsRouter.get('/:id/messages', async (req, res) => {
  const { id } = parse(uuidParams, req.params);
  res.json({ data: await conversationService.getMessages(getActor(req), id) });
});
