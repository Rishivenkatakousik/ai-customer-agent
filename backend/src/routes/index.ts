import { Router } from 'express';
import { adminRouter } from './admin.js';
import { authRouter } from './auth.js';
import { chatRouter } from './chat.js';
import { conversationsRouter } from './conversations.js';
import { knowledgeRouter } from './knowledge.js';
import { ordersRouter } from './orders.js';
import { productsRouter } from './products.js';
import { refundsRouter } from './refunds.js';
import { ticketsRouter } from './tickets.js';

/** Everything under /api. Add a new resource by creating its router and mounting it here. */
export const apiRouter = Router();

apiRouter.use('/auth', authRouter);
apiRouter.use('/products', productsRouter);
apiRouter.use('/orders', ordersRouter);
apiRouter.use('/refunds', refundsRouter);
apiRouter.use('/tickets', ticketsRouter);
apiRouter.use('/conversations', conversationsRouter);
apiRouter.use('/chat', chatRouter);
apiRouter.use('/knowledge', knowledgeRouter);
apiRouter.use('/admin', adminRouter);

export { internalRouter } from './internal.js';
