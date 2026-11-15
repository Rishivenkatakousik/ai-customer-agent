/**
 * Loads the sample policy documents from <repo>/seed/knowledge into the knowledge base.
 *
 *   npm run db:seed:knowledge            # add the ones that are not there yet
 *   npm run db:seed:knowledge -- --force # replace them
 *
 * Goes through the same service the upload API uses, so each document is handed to
 * the AI service for chunking and embedding. The AI service must be running (and
 * have an OpenAI key) for the documents to reach "ready".
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { env } from '../config/env.js';
import { isDocumentExtension } from '../middleware/upload.js';
import * as knowledgeService from '../services/knowledge.service.js';
import type { Actor } from '../types/actor.js';
import { db, pool } from './index.js';
import { knowledgeDocuments, users } from './schema.js';

const SOURCE_DIR = path.resolve(import.meta.dirname, '../../../seed/knowledge');
const WAIT_MS = 120_000;
const force = process.argv.includes('--force');

async function main() {
  const [admin] = await db.select().from(users).where(eq(users.role, 'admin')).limit(1);
  if (!admin) throw new Error('No admin user found. Run `npm run db:seed` first.');
  const actor: Actor = { userId: admin.id, role: 'admin', via: 'user' };

  const files = (await fs.readdir(SOURCE_DIR)).filter((name) => isDocumentExtension(path.extname(name).toLowerCase())).sort();
  if (files.length === 0) throw new Error(`No documents found in ${SOURCE_DIR}`);

  const existing = await db.select().from(knowledgeDocuments).where(inArray(knowledgeDocuments.filename, files));
  await fs.mkdir(env.UPLOAD_DIR, { recursive: true });

  const started: string[] = [];
  for (const name of files) {
    const previous = existing.filter((document) => document.filename === name);
    if (previous.length > 0 && !force) {
      console.log(`  skip     ${name} (already in the knowledge base; use --force to replace)`);
      continue;
    }
    for (const document of previous) await knowledgeService.deleteDocument(actor, document.id);

    // Same as an upload: the file is stored under a generated name inside UPLOAD_DIR.
    const storedName = `${randomUUID()}${path.extname(name).toLowerCase()}`;
    const storedPath = path.join(env.UPLOAD_DIR, storedName);
    await fs.copyFile(path.join(SOURCE_DIR, name), storedPath);
    const { size } = await fs.stat(storedPath);

    const document = await knowledgeService.createDocument(actor, { originalname: name, filename: storedName, path: storedPath, size });
    console.log(`  added    ${name}`);
    started.push(document.id);
  }

  if (started.length === 0) return;

  // Ingestion runs in the AI service; wait for it to report back.
  console.log('\nWaiting for the AI service to process the documents...');
  const deadline = Date.now() + WAIT_MS;
  let documents = await db.select().from(knowledgeDocuments).where(inArray(knowledgeDocuments.id, started));
  while (documents.some((d) => d.processingStatus === 'pending' || d.processingStatus === 'processing') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    documents = await db.select().from(knowledgeDocuments).where(inArray(knowledgeDocuments.id, started));
  }

  for (const document of documents.sort((a, b) => a.filename.localeCompare(b.filename))) {
    const detail = document.processingStatus === 'ready' ? `${document.chunkCount} chunks` : (document.error ?? 'still processing');
    console.log(`  ${document.processingStatus.padEnd(10)} ${document.filename}  (${detail})`);
  }
  if (documents.some((d) => d.processingStatus !== 'ready')) process.exitCode = 1;
}

try {
  await main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
