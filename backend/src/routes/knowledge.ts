import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { uploadLimiter } from '../middleware/rateLimit.js';
import { requireAdmin } from '../middleware/requireRole.js';
import { uploadDocument } from '../middleware/upload.js';
import * as knowledgeService from '../services/knowledge.service.js';
import { BadRequestError } from '../utils/errors.js';
import { getActor } from '../utils/http.js';
import { parse } from '../utils/validate.js';
import { uuidParams } from '../validators/common.js';

/** Knowledge-base management is admin only. */
export const knowledgeRouter = Router();

knowledgeRouter.use(authenticate, requireAdmin);

knowledgeRouter.post('/upload', uploadLimiter, uploadDocument, async (req, res) => {
  if (!req.file) throw new BadRequestError('FILE_REQUIRED', 'Attach a PDF, DOCX or TXT file in the "file" field');
  res.status(201).json({ data: await knowledgeService.createDocument(getActor(req), req.file) });
});

knowledgeRouter.get('/documents', async (_req, res) => {
  res.json({ data: await knowledgeService.listDocuments() });
});

knowledgeRouter.post('/documents/:id/reprocess', async (req, res) => {
  const { id } = parse(uuidParams, req.params);
  res.json({ data: await knowledgeService.reprocessDocument(getActor(req), id) });
});

knowledgeRouter.delete('/documents/:id', async (req, res) => {
  const { id } = parse(uuidParams, req.params);
  await knowledgeService.deleteDocument(getActor(req), id);
  res.status(204).end();
});
