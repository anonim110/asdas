import { randomUUID } from 'crypto';

// StoredUpload also backs public media. Namespacing keeps new private rows out
// of the public handler without rewriting old files or changing the schema.
export const privateUploadPrefix = 'dm-';
export const isPrivateUploadId = (id: string) => /^dm-[0-9a-f]{32}$/.test(id);

export function dmAttachmentPath(conversationId: string, id: string) {
  return `/api/conversations/${conversationId}/attachments/${id}`;
}

export function newDmAttachment(conversationId: string, file?: Express.Multer.File) {
  if (!file) return undefined;
  const id = privateUploadPrefix + randomUUID().replace(/-/g, '');
  return {
    url: dmAttachmentPath(conversationId, id),
    data: { id, data: file.buffer, mimeType: file.mimetype, size: file.size },
  };
}

export function attachmentIdFromPath(conversationId: string, url?: string | null) {
  if (!url) return undefined;
  const prefix = dmAttachmentPath(conversationId, '');
  const id = url.slice(prefix.length);
  return url.startsWith(prefix) && isPrivateUploadId(id) ? id : undefined;
}
