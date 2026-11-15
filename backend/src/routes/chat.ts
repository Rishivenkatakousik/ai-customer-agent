import { Router, type Response } from 'express';
import { authenticate } from '../middleware/auth.js';
import { chatLimiter } from '../middleware/rateLimit.js';
import * as chatService from '../services/chat.service.js';
import { getActor } from '../utils/http.js';
import { parse } from '../utils/validate.js';
import { approvalBody, chatBody } from '../validators/chat.js';
import { uuidParams } from '../validators/common.js';

export const chatRouter = Router();

chatRouter.use(authenticate, chatLimiter);

/**
 * Streams a turn to the browser as server-sent events (see ChatEvent in chat.service).
 *
 * If the browser goes away mid-reply, the turn is still read to the end so the
 * reply is saved and the conversation is not left half-finished.
 */
async function streamTurn(res: Response, events: AsyncGenerator<chatService.ChatEvent>): Promise<void> {
  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no', // tell nginx-style proxies not to buffer the stream
  });
  res.flushHeaders();

  let open = true;
  res.on('close', () => {
    open = false;
  });

  for await (const { event, data } of events) {
    if (open) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }
  if (open) res.end();
}

/** Send a message. Without `conversationId` a new conversation is started. */
chatRouter.post('/', async (req, res) => {
  const turn = await chatService.startTurn(getActor(req), parse(chatBody, req.body));
  await streamTurn(res, turn.events);
});

/** Approve or decline what the agent asked permission for. */
chatRouter.post('/:id/resume', async (req, res) => {
  const { id } = parse(uuidParams, req.params);
  const turn = await chatService.startApproval(getActor(req), id, parse(approvalBody, req.body));
  await streamTurn(res, turn.events);
});
