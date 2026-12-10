import { useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import { FileCode2, FileText, Image as ImageIcon, Paperclip, X } from 'lucide-react';
import type { AttachmentItem } from '../shared/types';
import { L } from './i18n';
import { call, Modal } from './ui';

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TURN_ATTACHMENTS = 10;

export function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return bytes + ' B';
}

function readAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(L('读取文件「' + file.name + '」失败', "Couldn't read " + file.name)));
    reader.readAsDataURL(file);
  });
}

function normalizeClipboardFileName(file: File, index: number): string {
  const raw = (file.name || '').trim();
  if (raw && raw !== 'image.png' && raw !== 'blob') return raw;
  const now = new Date();
  const stamp = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join('');
  const ext = (file.type.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '');
  return `${L('粘贴图片', 'pasted-image')}-${stamp}${index > 0 ? '-' + (index + 1) : ''}.${ext || 'png'}`;
}

export function extractClipboardFiles(e: ClipboardEvent): File[] {
  const dt = e.clipboardData;
  if (!dt) return [];
  const files: File[] = [];
  if (dt.files && dt.files.length > 0) {
    for (let i = 0; i < dt.files.length; i++) {
      const f = dt.files.item(i);
      if (f) files.push(f);
    }
  } else if (dt.items) {
    for (let i = 0; i < dt.items.length; i++) {
      const item = dt.items[i];
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  if (!files.length) return [];

  // Disambiguate rich-text copies (Word/Excel/Docs put both multi-line text and a table PNG on clipboard)
  // from genuine screenshot pastes (empty plain text) or Finder/Explorer file copies (plain text === filename).
  const plain = dt.getData('text/plain').trim();
  if (plain && !files.some((f) => f.name === plain || plain.endsWith('/' + f.name) || plain.endsWith('\\' + f.name))) {
    return [];
  }
  return files;
}

export async function stageBrowserFiles(
  files: File[],
  existingCount: number,
): Promise<AttachmentItem[]> {
  if (existingCount + files.length > MAX_TURN_ATTACHMENTS) {
    throw new Error(L('单条消息最多附加 ' + MAX_TURN_ATTACHMENTS + ' 个文件或图片', 'A message can carry up to ' + MAX_TURN_ATTACHMENTS + ' files or images'));
  }
  for (const f of files) {
    if (f.size > MAX_FILE_BYTES) {
      throw new Error(L('「' + (f.name || '粘贴内容') + '」超过 25 MB 限制', (f.name || 'Pasted content') + ' is over the 25 MB limit'));
    }
  }
  const staged: AttachmentItem[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const dataUrl = await readAsDataURL(file);
    const saved = await call<AttachmentItem>({
      type: 'attachment.stage',
      name: normalizeClipboardFileName(file, i),
      mime: file.type || '',
      data: dataUrl,
    });
    staged.push(saved);
  }
  return staged;
}

export function useAttachmentDropZone(
  items: AttachmentItem[],
  append: (added: AttachmentItem[]) => void,
  onError: (msg: string) => void,
  disabled = false,
) {
  const [dragging, setDragging] = useState(false);
  const [staging, setStaging] = useState(false);
  const dragDepth = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const ingestFiles = async (files: File[]) => {
    if (!files.length || disabled) return;
    setStaging(true);
    try {
      const added = await stageBrowserFiles(files, items.length);
      if (added.length) append(added);
    } catch (e) {
      onError(String(e instanceof Error ? e.message : e));
    } finally {
      setStaging(false);
    }
  };

  const onPaste = (e: ClipboardEvent) => {
    if (disabled) return;
    const files = extractClipboardFiles(e);
    if (!files.length) return;
    e.preventDefault();
    void ingestFiles(files);
  };

  const onDragEnter = (e: DragEvent) => {
    if (disabled || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    dragDepth.current++;
    setDragging(true);
  };

  const onDragOver = (e: DragEvent) => {
    if (disabled || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const onDragLeave = (e: DragEvent) => {
    if (disabled) return;
    e.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };

  const onDrop = (e: DragEvent) => {
    if (disabled) return;
    dragDepth.current = 0;
    setDragging(false);
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    void ingestFiles(Array.from(e.dataTransfer.files));
  };

  const openPicker = async () => {
    if (disabled || staging) return;
    if (items.length >= MAX_TURN_ATTACHMENTS) {
      onError(L('单条消息最多附加 ' + MAX_TURN_ATTACHMENTS + ' 个文件或图片', 'A message can carry up to ' + MAX_TURN_ATTACHMENTS + ' files or images'));
      return;
    }
    setStaging(true);
    try {
      const picked = await call<AttachmentItem[] | null>({ type: 'attachment.pick' });
      if (Array.isArray(picked)) {
        if (picked.length) append(picked.slice(0, MAX_TURN_ATTACHMENTS - items.length));
        return;
      }
      fileInputRef.current?.click();
    } catch {
      fileInputRef.current?.click();
    } finally {
      setStaging(false);
    }
  };

  return {
    dragging,
    staging,
    fileInputRef,
    ingestFiles,
    openPicker,
    dropProps: { onDragEnter, onDragOver, onDragLeave, onDrop },
    onPaste,
  };
}

export function AttachmentPickerButton({
  disabled,
  staging,
  openPicker,
  fileInputRef,
  onFilesSelected,
}: {
  disabled?: boolean;
  staging?: boolean;
  openPicker: () => void;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onFilesSelected: (files: File[]) => void;
}) {
  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const list = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (list.length) onFilesSelected(list);
        }}
      />
      <button
        type="button"
        className="text attach-trigger"
        disabled={disabled || staging}
        aria-label={L('添加图片或文件', 'Add images or files')}
        title={L('添加图片或文件（也可以直接粘贴截图或把文件拖到输入框）', 'Add images or files (you can also paste a screenshot or drop files on the message box)')}
        onClick={openPicker}
      >
        <Paperclip size={14} />
        {staging ? L('正在读取…', 'Reading…') : L('图片 / 文件', 'Images / files')}
      </button>
    </>
  );
}

export function ComposerAttachmentStrip({
  items,
  onRemove,
}: {
  items: AttachmentItem[];
  onRemove: (id: string) => void;
}) {
  const [preview, setPreview] = useState<AttachmentItem | null>(null);
  if (!items.length) return null;
  return (
    <>
      <div className="attachment-strip" aria-label={L('待发送附件', 'Attachments to send')}>
        {items.map((att) => (
          <div key={att.id} className={'attachment-card ' + att.kind}>
            {att.kind === 'image' && att.previewUrl ? (
              <button
                type="button"
                className="attachment-thumb"
                title={L('预览 ', 'Preview ') + att.name}
                onClick={() => setPreview(att)}
              >
                <img src={att.previewUrl} alt={att.name} />
              </button>
            ) : (
              <span className="attachment-icon">
                {att.kind === 'image' ? (
                  <ImageIcon size={16} />
                ) : att.kind === 'text' ? (
                  <FileCode2 size={16} />
                ) : (
                  <FileText size={16} />
                )}
              </span>
            )}
            <span className="attachment-meta">
              <strong title={att.name}>{att.name}</strong>
              <small>{formatFileSize(att.size)}</small>
            </span>
            <button
              type="button"
              className="attachment-remove"
              aria-label={L('移除附件 ', 'Remove attachment ') + att.name}
              onClick={() => onRemove(att.id)}
            >
              <X size={13} />
            </button>
          </div>
        ))}
      </div>
      {preview?.previewUrl && (
        <Modal title={preview.name} close={() => setPreview(null)}>
          <div className="attachment-lightbox">
            <img src={preview.previewUrl} alt={preview.name} />
          </div>
        </Modal>
      )}
    </>
  );
}

export function MessageAttachments({ items }: { items?: AttachmentItem[] }) {
  const [preview, setPreview] = useState<AttachmentItem | null>(null);
  if (!items?.length) return null;
  const images = items.filter((a) => a.kind === 'image' && a.previewUrl);
  const files = items.filter((a) => !(a.kind === 'image' && a.previewUrl));
  return (
    <div className="msg-attachments">
      {images.length > 0 && (
        <div className="msg-images">
          {images.map((img) => (
            <button
              key={img.id}
              type="button"
              className="msg-image-btn"
              title={img.name + L(' · 点击放大查看', ' · Click to enlarge')}
              onClick={() => setPreview(img)}
            >
              <img src={img.previewUrl} alt={img.name} />
            </button>
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="msg-files">
          {files.map((f) => (
            <span key={f.id} className="msg-file-pill" title={f.name}>
              {f.kind === 'text' ? <FileCode2 size={13} /> : <FileText size={13} />}
              <span>{f.name}</span>
              <small>{formatFileSize(f.size)}</small>
            </span>
          ))}
        </div>
      )}
      {preview?.previewUrl && (
        <Modal title={preview.name} close={() => setPreview(null)}>
          <div className="attachment-lightbox">
            <img src={preview.previewUrl} alt={preview.name} />
          </div>
        </Modal>
      )}
    </div>
  );
}
