import fs from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../src/config/env.js';
import type { User } from '../src/db/schema.js';
import * as aiService from '../src/services/ai.service.js';
import { api, as, createUser, resetDb } from './helpers.js';

// The Python AI service is not part of these tests: its client is replaced with a stub.
vi.mock('../src/services/ai.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof aiService>()),
  requestIngestion: vi.fn(async () => undefined),
  searchKnowledge: vi.fn(),
}));
const requestIngestion = vi.mocked(aiService.requestIngestion);
const searchKnowledge = vi.mocked(aiService.searchKnowledge);

let admin: User;
let customer: User;

beforeEach(async () => {
  requestIngestion.mockReset().mockResolvedValue(undefined);
  await resetDb();
  fs.rmSync(env.UPLOAD_DIR, { recursive: true, force: true });
  [admin, customer] = await Promise.all([createUser({ role: 'admin' }), createUser()]);
});

const upload = (user: User, content: Buffer | string, filename: string) =>
  api().post('/api/knowledge/upload').set(as(user)).attach('file', Buffer.from(content), filename);

const storedFiles = () => (fs.existsSync(env.UPLOAD_DIR) ? fs.readdirSync(env.UPLOAD_DIR) : []);

describe('knowledge base documents', () => {
  it('stores an upload as a pending document under a generated file name', async () => {
    const response = await upload(admin, 'Refunds are accepted within 30 days of delivery.', 'refund-policy.txt');

    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({
      filename: 'refund-policy.txt',
      documentType: 'txt',
      processingStatus: 'pending',
      chunkCount: 0,
      uploadedBy: admin.id,
    });
    expect(response.body.data.storagePath).toMatch(/^[0-9a-f-]{36}\.txt$/);
    expect(storedFiles()).toEqual([response.body.data.storagePath]);
    expect(requestIngestion).toHaveBeenCalledExactlyOnceWith(response.body.data.id);

    const list = await api().get('/api/knowledge/documents').set(as(admin));
    expect(list.body.data).toHaveLength(1);
  });

  it('keeps the upload but marks it failed when the AI service is down, and can reprocess it later', async () => {
    requestIngestion.mockRejectedValueOnce(new aiService.AiServiceError('AI service is unreachable'));

    const uploaded = await upload(admin, 'Refunds are accepted within 30 days.', 'refund-policy.txt');
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.data.processingStatus).toBe('failed');
    expect(uploaded.body.data.error).toMatch(/AI service could not be reached/);
    expect(storedFiles()).toHaveLength(1); // the file is kept for the retry

    const retried = await api().post(`/api/knowledge/documents/${uploaded.body.data.id}/reprocess`).set(as(admin));
    expect(retried.status).toBe(200);
    expect(retried.body.data).toMatchObject({ processingStatus: 'pending', error: null });
    expect(requestIngestion).toHaveBeenCalledTimes(2);

    expect((await api().post(`/api/knowledge/documents/${uploaded.body.data.id}/reprocess`).set(as(customer))).status).toBe(403);
    expect((await api().post('/api/knowledge/documents/00000000-0000-4000-8000-000000000000/reprocess').set(as(admin))).status).toBe(404);
  });

  it('does not start ingestion for rejected uploads', async () => {
    await upload(admin, 'this is not a pdf', 'fake.pdf');
    await upload(customer, 'text', 'a.txt');
    expect(requestIngestion).not.toHaveBeenCalled();
  });

  it('accepts real PDF and DOCX content', async () => {
    expect((await upload(admin, '%PDF-1.7\n...', 'guide.pdf')).body.data.documentType).toBe('pdf');
    expect((await upload(admin, Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00]), 'guide.docx')).body.data.documentType).toBe('docx');
  });

  it('rejects unsupported types and files whose content does not match the extension', async () => {
    const wrongType = await upload(admin, 'MZ...', 'tool.exe');
    expect(wrongType.status).toBe(400);
    expect(wrongType.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');

    const fakePdf = await upload(admin, 'this is not a pdf', 'fake.pdf');
    expect(fakePdf.status).toBe(400);
    expect(fakePdf.body.error.code).toBe('INVALID_FILE_CONTENT');

    const empty = await upload(admin, '', 'empty.txt');
    expect(empty.status).toBe(400);

    expect(storedFiles()).toEqual([]); // nothing left behind
  });

  it('never uses the client’s file name as a path', async () => {
    const response = await upload(admin, 'harmless', '../../escape.txt');
    expect(response.status).toBe(201);
    expect(response.body.data.filename).toBe('escape.txt');
    expect(fs.existsSync(path.join(env.UPLOAD_DIR, response.body.data.storagePath))).toBe(true);
  });

  it('requires a file', async () => {
    const response = await api().post('/api/knowledge/upload').set(as(admin));
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe('FILE_REQUIRED');
  });

  it('deletes the record and the stored file', async () => {
    const document = (await upload(admin, 'Shipping takes 3 to 5 days.', 'shipping.txt')).body.data;

    expect((await api().delete(`/api/knowledge/documents/${document.id}`).set(as(admin))).status).toBe(204);
    expect(storedFiles()).toEqual([]);
    expect((await api().get('/api/knowledge/documents').set(as(admin))).body.data).toEqual([]);
    expect((await api().delete(`/api/knowledge/documents/${document.id}`).set(as(admin))).status).toBe(404);
  });

  it('lets an admin try a question against the knowledge base', async () => {
    searchKnowledge.mockResolvedValueOnce({
      min_score: 0.3,
      results: [{ document_id: 'd1', filename: 'refund-policy.pdf', page: 1, chunk_index: 0, score: 0.71, content: 'Refunds within 30 days.' }],
    });

    const response = await api().post('/api/knowledge/search').set(as(admin)).send({ query: ' refund window ', k: 3 });

    expect(response.status).toBe(200);
    expect(searchKnowledge).toHaveBeenCalledWith('refund window', 3);
    expect(response.body.data).toEqual({
      query: 'refund window',
      minScore: 0.3,
      results: [{ documentId: 'd1', filename: 'refund-policy.pdf', page: 1, chunkIndex: 0, score: 0.71, content: 'Refunds within 30 days.' }],
    });

    expect((await api().post('/api/knowledge/search').set(as(customer)).send({ query: 'x' })).status).toBe(403);
    expect((await api().post('/api/knowledge/search').set(as(admin)).send({ query: '' })).status).toBe(400);

    searchKnowledge.mockRejectedValueOnce(new aiService.AiServiceError('AI service is unreachable'));
    const down = await api().post('/api/knowledge/search').set(as(admin)).send({ query: 'refund' });
    expect(down.status).toBe(503);
    expect(down.body.error.code).toBe('AI_SERVICE_UNAVAILABLE');
  });

  it('is closed to customers and anonymous callers', async () => {
    expect((await upload(customer, 'text', 'a.txt')).status).toBe(403);
    expect((await api().get('/api/knowledge/documents').set(as(customer))).status).toBe(403);
    expect((await api().get('/api/knowledge/documents')).status).toBe(401);
    expect(storedFiles()).toEqual([]);
  });
});
