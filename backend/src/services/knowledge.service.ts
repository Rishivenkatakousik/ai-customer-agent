import fs from 'node:fs/promises';
import path from 'node:path';
import { desc, eq } from 'drizzle-orm';
import { env } from '../config/env.js';
import { db } from '../db/index.js';
import { knowledgeDocuments, type KnowledgeDocument } from '../db/schema.js';
import { DOCUMENT_TYPES, isDocumentExtension, type DocumentExtension } from '../middleware/upload.js';
import type { Actor } from '../types/actor.js';
import { BadRequestError, NotFoundError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';
import type { DocumentStatusInput } from '../validators/knowledge.js';
import * as aiService from './ai.service.js';
import { recordAudit } from './audit.service.js';

export type UploadedFile = { originalname: string; filename: string; path: string; size: number };

const storedFilePath = (storagePath: string) => path.join(env.UPLOAD_DIR, path.basename(storagePath));

async function removeFile(filePath: string): Promise<void> {
  await fs.rm(filePath, { force: true }).catch((err: unknown) => logger.warn({ err, filePath }, 'could not remove file'));
}

/** Checks the first bytes of the file, since an extension and a MIME header are both client-supplied. */
async function contentMatches(extension: DocumentExtension, filePath: string): Promise<boolean> {
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(8192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const head = buffer.subarray(0, bytesRead);

    switch (extension) {
      case '.pdf':
        return head.subarray(0, 5).toString('latin1') === '%PDF-';
      case '.docx': // a DOCX is a ZIP archive
        return head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
      case '.txt':
        return bytesRead > 0 && !head.includes(0);
    }
  } finally {
    await handle.close();
  }
}

/**
 * Hands a document to the AI service for chunking and embedding. If the AI service
 * cannot be reached the document is marked `failed` with an explanation, and an
 * admin can retry with `reprocessDocument` once it is running.
 */
async function startIngestion(document: KnowledgeDocument): Promise<KnowledgeDocument> {
  try {
    await aiService.requestIngestion(document.id);
    return document;
  } catch (err) {
    logger.warn({ err, documentId: document.id }, 'could not start document ingestion');
    return updateProcessingStatus(document.id, {
      status: 'failed',
      error: 'The AI service could not be reached, so the document was not processed. Start it and choose Reprocess.',
    });
  }
}

/**
 * Registers an uploaded file as a `pending` knowledge document and starts its
 * ingestion. The AI service reports progress through `updateProcessingStatus`.
 */
export async function createDocument(actor: Actor, file: UploadedFile): Promise<KnowledgeDocument> {
  const extension = path.extname(file.originalname).toLowerCase();
  if (!isDocumentExtension(extension) || !(await contentMatches(extension, file.path))) {
    await removeFile(file.path);
    throw new BadRequestError('INVALID_FILE_CONTENT', 'The file is empty or its content does not match its type (PDF, DOCX or TXT).');
  }

  let document: KnowledgeDocument;
  try {
    document = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(knowledgeDocuments)
        .values({
          filename: path.basename(file.originalname).slice(0, 255),
          documentType: DOCUMENT_TYPES[extension].type,
          mimeType: DOCUMENT_TYPES[extension].mimeTypes[0],
          storagePath: file.filename,
          sizeBytes: file.size,
          uploadedBy: actor.userId,
        })
        .returning();
      if (!created) throw new Error('document insert returned no row');

      await recordAudit(tx, actor, {
        action: 'knowledge.upload',
        entity: 'knowledge_document',
        entityId: created.id,
        payload: { filename: created.filename, sizeBytes: created.sizeBytes },
      });
      return created;
    });
  } catch (err) {
    await removeFile(file.path);
    throw err;
  }

  // After the commit: the AI service reads the document back through the internal API.
  return startIngestion(document);
}

/** Runs ingestion again, e.g. after a failure. Existing chunks are replaced, not duplicated. */
export async function reprocessDocument(actor: Actor, documentId: string): Promise<KnowledgeDocument> {
  const [document] = await db
    .update(knowledgeDocuments)
    .set({ processingStatus: 'pending', error: null })
    .where(eq(knowledgeDocuments.id, documentId))
    .returning();
  if (!document) throw new NotFoundError('Document');

  await recordAudit(db, actor, {
    action: 'knowledge.reprocess',
    entity: 'knowledge_document',
    entityId: document.id,
    payload: { filename: document.filename },
  });
  return startIngestion(document);
}

export async function listDocuments(): Promise<KnowledgeDocument[]> {
  return db.select().from(knowledgeDocuments).orderBy(desc(knowledgeDocuments.createdAt));
}

export async function getDocument(documentId: string): Promise<KnowledgeDocument> {
  const [document] = await db.select().from(knowledgeDocuments).where(eq(knowledgeDocuments.id, documentId));
  if (!document) throw new NotFoundError('Document');
  return document;
}

/** Deletes the document, its chunks (FK cascade) and the stored file. */
export async function deleteDocument(actor: Actor, documentId: string): Promise<void> {
  const document = await db.transaction(async (tx) => {
    const [deleted] = await tx.delete(knowledgeDocuments).where(eq(knowledgeDocuments.id, documentId)).returning();
    if (!deleted) throw new NotFoundError('Document');

    await recordAudit(tx, actor, {
      action: 'knowledge.delete',
      entity: 'knowledge_document',
      entityId: deleted.id,
      payload: { filename: deleted.filename, chunkCount: deleted.chunkCount },
    });
    return deleted;
  });

  await removeFile(storedFilePath(document.storagePath));
}

/** Ingestion progress callback from the AI service. */
export async function updateProcessingStatus(documentId: string, input: DocumentStatusInput): Promise<KnowledgeDocument> {
  const [updated] = await db
    .update(knowledgeDocuments)
    .set({
      processingStatus: input.status,
      ...(input.chunkCount !== undefined ? { chunkCount: input.chunkCount } : {}),
      error: input.status === 'failed' ? (input.error ?? 'Processing failed') : null,
    })
    .where(eq(knowledgeDocuments.id, documentId))
    .returning();
  if (!updated) throw new NotFoundError('Document');
  return updated;
}
