import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { env } from '../config/env.js';
import { BadRequestError } from '../utils/errors.js';

export const DOCUMENT_TYPES = {
  '.pdf': { type: 'pdf', mimeTypes: ['application/pdf'] },
  '.docx': {
    type: 'docx',
    mimeTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  },
  '.txt': { type: 'txt', mimeTypes: ['text/plain'] },
} as const;

export type DocumentExtension = keyof typeof DOCUMENT_TYPES;

export const isDocumentExtension = (ext: string): ext is DocumentExtension => ext in DOCUMENT_TYPES;

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdirSync(env.UPLOAD_DIR, { recursive: true });
    cb(null, env.UPLOAD_DIR);
  },
  // The stored name is generated here; the client's file name is never used as a path.
  filename: (_req, file, cb) => cb(null, `${randomUUID()}${path.extname(file.originalname).toLowerCase()}`),
});

/** Accepts one PDF, DOCX or TXT file in the `file` field. Content is re-checked in the knowledge service. */
export const uploadDocument = multer({
  storage,
  limits: { fileSize: env.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!isDocumentExtension(ext)) {
      cb(new BadRequestError('UNSUPPORTED_FILE_TYPE', 'Only PDF, DOCX and TXT files are supported'));
      return;
    }
    cb(null, true);
  },
}).single('file');
