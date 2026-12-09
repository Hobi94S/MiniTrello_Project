import { apiRequest } from './api';
import { MAX_ATTACHMENT_SIZE_BYTES, validateAttachmentSize } from '../types/attachments';
import type { LegacyAttachment } from '../types/attachments';

interface UploadTicket {
  id: string;
  fileName: string;
  contentType: string;
  size: number;
  uploadUrl: string;
}

async function uploadFile(cardId: string, file: File, legacyId?: string) {
  validateAttachmentSize(file.size);
  const contentType = file.type || 'application/octet-stream';
  const ticket = await apiRequest<UploadTicket>(`/cards/${encodeURIComponent(cardId)}/attachments/upload-url`, {
    method: 'POST',
    body: JSON.stringify({ fileName: file.name, contentType, size: file.size, ...(legacyId ? { legacyId } : {}) }),
  });
  const response = await fetch(ticket.uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body: file,
  });
  if (!response.ok) throw new Error(`O armazenamento recusou "${file.name}" (${response.status}).`);

  await apiRequest(`/cards/${encodeURIComponent(cardId)}/attachments`, {
    method: 'POST',
    body: JSON.stringify({
      id: ticket.id,
      fileName: file.name,
      contentType,
      size: file.size,
    }),
  });
}

export async function uploadAttachments(cardId: string, files: File[]) {
  const errors: string[] = [];
  for (const file of files) {
    try {
      await uploadFile(cardId, file);
    } catch (reason) {
      errors.push(reason instanceof Error ? reason.message : `Falha ao enviar "${file.name}".`);
    }
  }
  if (errors.length) throw new Error(errors.join(' '));
}

export async function uploadLegacyAttachment(cardId: string, attachment: LegacyAttachment) {
  if (!attachment.dataUrl.startsWith('data:')) {
    throw new Error(`O conteúdo local de "${attachment.name}" não é uma Data URL válida.`);
  }
  if (attachment.size > MAX_ATTACHMENT_SIZE_BYTES) {
    throw new Error(`"${attachment.name}" excede o limite atual de 5 MB.`);
  }
  const response = await fetch(attachment.dataUrl);
  if (!response.ok) throw new Error(`Não foi possível ler "${attachment.name}" do armazenamento local.`);
  const blob = await response.blob();
  if (blob.size !== attachment.size) {
    throw new Error(`O tamanho salvo de "${attachment.name}" não corresponde aos seus dados.`);
  }
  const file = new File([blob], attachment.name, { type: attachment.type || blob.type });
  await uploadFile(cardId, file, attachment.id);
}
