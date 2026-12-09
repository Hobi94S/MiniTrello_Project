export interface Attachment {
  id: string;
  name: string;
  type: string;
  size: number;
}

export interface LegacyAttachment extends Attachment {
  dataUrl: string;
}

export const MAX_ATTACHMENT_SIZE_BYTES = 5 * 1024 * 1024;

export function validateAttachmentSize(size: number) {
  if (!Number.isFinite(size) || size < 0) {
    throw new Error('O tamanho do arquivo é inválido.');
  }
  if (size > MAX_ATTACHMENT_SIZE_BYTES) {
    throw new Error('Cada arquivo deve ter no máximo 5 MB.');
  }
}
