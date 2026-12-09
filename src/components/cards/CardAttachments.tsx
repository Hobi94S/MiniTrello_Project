import { useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { apiRequest } from '../../lib/api';
import { uploadAttachments } from '../../lib/attachments';
import type { Attachment } from '../../types/attachments';
import type { Card } from '../../types/cards';

function formatFileSize(size: number) {
  if (size < 1024) return `${size} B`;
  return `${(size / 1024).toFixed(0)} KB`;
}

export function CardAttachments({ card }: { card: Card }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attachments = card.attachments ?? [];

  async function onFilesSelected(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    if (!files.length) return;

    setUploading(true);
    setError(null);
    try {
      await uploadAttachments(card.id, files);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível enviar os arquivos.');
    } finally {
      setUploading(false);
      input.value = '';
    }
  }

  async function download(attachment: Attachment) {
    setError(null);
    try {
      const { downloadUrl } = await apiRequest<{ downloadUrl: string }>(
        `/attachments/${encodeURIComponent(attachment.id)}/download-url`,
      );
      const link = document.createElement('a');
      link.href = downloadUrl;
      link.download = attachment.name;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.click();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível baixar o anexo.');
    }
  }

  async function remove(attachment: Attachment) {
    setError(null);
    try {
      await apiRequest(`/attachments/${encodeURIComponent(attachment.id)}`, { method: 'DELETE' });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível remover o anexo.');
    }
  }

  return (
    <section className="card-attachments" aria-label={`Anexos do cartão ${card.title}`}>
      <div className="attachments-heading">
        <h4>Anexos <span>{attachments.length}</span></h4>
        <button
          type="button"
          className="attachment-add"
          onClick={() => inputRef.current?.click()}
          disabled={uploading}
        >
          {uploading ? 'Enviando…' : '+ Anexar'}
        </button>
        <input
          ref={inputRef}
          className="attachment-input"
          type="file"
          multiple
          onChange={onFilesSelected}
          aria-label="Selecionar arquivos para anexar"
        />
      </div>
      {attachments.length === 0 && <p className="attachments-empty">Nenhum arquivo anexado.</p>}
      {attachments.length > 0 && (
        <ul className="attachment-list">
          {attachments.map((attachment) => (
            <li key={attachment.id}>
              <button
                type="button"
                className="attachment-download"
                onClick={() => void download(attachment)}
                title={`Baixar ${attachment.name}`}
              >
                <span className="attachment-name">{attachment.name}</span>
                <small>{formatFileSize(attachment.size)}</small>
              </button>
              <button
                type="button"
                className="attachment-remove"
                onClick={() => void remove(attachment)}
                aria-label={`Remover anexo ${attachment.name}`}
                title={`Remover ${attachment.name}`}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <p className="attachment-hint">Até 5 MB por arquivo; armazenado em bucket privado.</p>
      {error && <p className="attachment-error" role="alert">{error}</p>}
    </section>
  );
}
