import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';
import { env } from '../config/env';
import { prisma } from '../config/prisma';
import { ApiError } from '../utils/apiError';

export const uploadRoot = path.resolve(process.cwd(), env.upload.dir);
export const uploadPublicPath = '/uploads';
fs.mkdirSync(uploadRoot, { recursive: true });

// Allowed upload types mapped to the extension the file is stored under.
// The extension MUST come from this map (never from the client-supplied
// filename): express.static picks the response Content-Type from the stored
// extension, so honouring an attacker-chosen name like "x.html" or "x.svg"
// would let uploaded files execute as HTML/SVG (stored XSS).
const ALLOWED: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'video/quicktime': '.mov',
  // Voice messages & round video notes recorded by the browser.
  'audio/webm': '.weba',
  'audio/ogg': '.ogg',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/wav': '.wav',
  'audio/x-m4a': '.m4a',
};

const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, uploadRoot),
  filename: (_req, file, cb) => {
    const ext = ALLOWED[file.mimetype] ?? '.bin';
    const name = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;
    cb(null, name);
  },
});

if (env.cloudinary.enabled) {
  cloudinary.config({
    cloud_name: env.cloudinary.cloudName,
    api_key: env.cloudinary.apiKey,
    api_secret: env.cloudinary.apiSecret,
    secure: true,
  });
}

export const upload = multer({
  storage:
    env.cloudinary.enabled || env.isProd
      ? multer.memoryStorage()
      : diskStorage,
  limits: { fileSize: env.upload.maxBytes },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype in ALLOWED) cb(null, true);
    else cb(new ApiError(400, `Unsupported file type: ${file.mimetype}`));
  },
});

function uploadToCloudinary(file: Express.Multer.File): Promise<UploadApiResponse> {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: env.cloudinary.folder,
        resource_type: 'auto',
        use_filename: false,
        unique_filename: true,
      },
      (error, result) => {
        if (error || !result) {
          reject(error ?? new Error('Cloudinary did not return an upload result'));
          return;
        }
        resolve(result);
      },
    );

    stream.end(file.buffer);
  });
}

// Stores an uploaded file permanently when Cloudinary is configured and
// otherwise returns the URL of the local disk copy created by Multer.
export async function storeUploadedFile(file: Express.Multer.File): Promise<string> {
  if (env.cloudinary.enabled) {
    const result = await uploadToCloudinary(file);
    return result.secure_url;
  }

  if (env.isProd) {
    if (!file.buffer) throw new Error('Uploaded file is missing its memory buffer');
    const stored = await prisma.storedUpload.create({
      data: {
        data: file.buffer,
        mimeType: file.mimetype,
        originalName: file.originalname.slice(0, 255),
        size: file.size,
      },
      select: { id: true },
    });
    return `${env.apiUrl}${uploadPublicPath}/${stored.id}`;
  }

  if (!file.filename) throw new Error('Uploaded file is missing its local filename');
  return `${env.apiUrl}${uploadPublicPath}/${file.filename}`;
}

export async function serveStoredUpload(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  const stored = await prisma.storedUpload.findUnique({
    where: { id: req.params.id },
    select: { data: true, mimeType: true, size: true },
  });
  if (!stored) {
    next();
    return;
  }

  res.set({
    'Content-Type': stored.mimeType,
    'Content-Length': String(stored.size),
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
    // Uploads must never execute as documents, even if a browser mishandles
    // the declared media type.
    'Content-Security-Policy': "default-src 'none'; sandbox",
  });
  res.send(Buffer.from(stored.data));
}

// ───────────── Content sniffing ─────────────
// The browser-supplied MIME type is trivially spoofed, so after Multer has
// accepted a file we also check its leading "magic bytes" really are what the
// declared type claims. Anything else is rejected and removed from disk.
const ascii = (b: Buffer, start: number, text: string) => b.length >= start + text.length && b.toString('latin1', start, start + text.length) === text;

const SIGNATURES: Record<string, (b: Buffer) => boolean> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/gif': (b) => ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a'),
  'image/webp': (b) => ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP'),
  'video/mp4': (b) => ascii(b, 4, 'ftyp'),
  'video/quicktime': (b) => ascii(b, 4, 'ftyp') || ascii(b, 4, 'moov') || ascii(b, 4, 'mdat') || ascii(b, 4, 'wide'),
  'video/webm': (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3,
  'audio/webm': (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3,
  'audio/ogg': (b) => ascii(b, 0, 'OggS'),
  'audio/mpeg': (b) => ascii(b, 0, 'ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  'audio/mp4': (b) => ascii(b, 4, 'ftyp'),
  'audio/x-m4a': (b) => ascii(b, 4, 'ftyp'),
  'audio/wav': (b) => ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE'),
};

function collectFiles(req: Request): Express.Multer.File[] {
  const out: Express.Multer.File[] = [];
  if (req.file) out.push(req.file);
  const files = req.files;
  if (Array.isArray(files)) out.push(...files);
  else if (files) for (const list of Object.values(files)) out.push(...list);
  return out;
}

function headerOf(file: Express.Multer.File): Buffer {
  if (file.buffer) return file.buffer.subarray(0, 16);
  if (!file.path) return Buffer.alloc(0);
  const fd = fs.openSync(file.path, 'r');
  try {
    const buf = Buffer.alloc(16);
    const read = fs.readSync(fd, buf, 0, 16, 0);
    return buf.subarray(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

// Place right after the Multer middleware on any route that accepts uploads.
export function verifyUploads(req: Request, _res: Response, next: NextFunction) {
  const files = collectFiles(req);
  const bad = files.find((file) => {
    const check = SIGNATURES[file.mimetype];
    return !check || !check(headerOf(file));
  });
  if (!bad) return next();

  for (const file of files) {
    if (file.path) fs.rm(file.path, { force: true }, () => {});
  }
  next(new ApiError(400, 'The uploaded file does not match its declared type'));
}
