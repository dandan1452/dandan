export interface ClipboardItemLike {
  kind: string;
  type: string;
  getAsFile(): File | null;
}

export interface ClipboardDataLike {
  items?: ArrayLike<ClipboardItemLike> | null;
  files?: ArrayLike<File> | null;
}

export interface ClipboardExtractOptions {
  isTextInputFocused?: boolean;
  now?: Date;
}

export interface ClipboardExtractResult {
  shouldIntercept: boolean;
  files: File[];
}

const MIME_TO_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
};

/**
 * 生成带精确到秒的时间戳截图文件名：clipboard_screenshot_YYYYMMDD_HHmmss.png
 */
export function formatClipboardScreenshotFilename(
  now: Date = new Date(),
  ext = 'png',
  index = 0
): string {
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const hh = String(now.getHours()).padStart(2, '0');
  const min = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  const suffix = index > 0 ? `_${index + 1}` : '';
  return `clipboard_screenshot_${yyyy}${mm}${dd}_${hh}${min}${ss}${suffix}.${ext}`;
}

/**
 * 判断文件名是否为浏览器默认的泛化剪贴板图片名（如 image.png, blob 等）
 */
function isGenericClipboardFilename(name: string): boolean {
  const trimmed = (name || '').trim().toLowerCase();
  if (!trimmed) return true;
  return (
    trimmed === 'image.png' ||
    trimmed === 'image.jpg' ||
    trimmed === 'image.jpeg' ||
    trimmed === 'image.webp' ||
    trimmed === 'image.gif' ||
    trimmed === 'image.bmp' ||
    trimmed === 'blob'
  );
}

/**
 * 从剪贴板事件数据中提取截图文件（严守防误触与文本粘贴兼容铁律）：
 * 1. 若剪贴板中没有图片文件（如用户在粘贴普通文字、订单号、事实说明），立即返回 { shouldIntercept: false, files: [] }，绝不拦截普通文字输入。
 * 2. 若焦点处于文本输入框内且剪贴板同时包含纯文本（text/plain），优先保留输入框文字粘贴，返回 { shouldIntercept: false, files: [] }。
 * 3. 若剪贴板包含图片文件（且焦点不在输入框内，或剪贴板内仅有纯截图文件无纯文本），提取图片并为默认 image.png 自动赋予规范时间戳文件名。
 */
export function extractClipboardImageFiles(
  clipboardData: ClipboardDataLike | null | undefined,
  options?: ClipboardExtractOptions
): ClipboardExtractResult {
  if (!clipboardData) {
    return { shouldIntercept: false, files: [] };
  }

  const now = options?.now ?? new Date();
  const isTextInputFocused = Boolean(options?.isTextInputFocused);

  const rawImageFiles: File[] = [];
  let hasPlainTextItem = false;

  if (clipboardData.items && clipboardData.items.length > 0) {
    for (let i = 0; i < clipboardData.items.length; i++) {
      const item = clipboardData.items[i];
      if (
        item.kind === 'string' &&
        (item.type === 'text/plain' || item.type === 'text/html')
      ) {
        if (item.type === 'text/plain') {
          hasPlainTextItem = true;
        }
      } else if (
        item.kind === 'file' &&
        typeof item.type === 'string' &&
        item.type.toLowerCase().startsWith('image/')
      ) {
        const file = item.getAsFile();
        if (file) {
          rawImageFiles.push(file);
        }
      }
    }
  } else if (clipboardData.files && clipboardData.files.length > 0) {
    for (let i = 0; i < clipboardData.files.length; i++) {
      const file = clipboardData.files[i];
      if (file && (file.type || '').toLowerCase().startsWith('image/')) {
        rawImageFiles.push(file);
      }
    }
  }

  // 铁律 1：如果剪贴板中没有图片文件，立即直接返回，绝不调用 preventDefault()
  if (rawImageFiles.length === 0) {
    return { shouldIntercept: false, files: [] };
  }

  // 铁律 2：如果当前焦点在文本输入框内，且剪贴板里同时带有纯文本，不拦截文本框的文字粘贴
  if (isTextInputFocused && hasPlainTextItem) {
    return { shouldIntercept: false, files: [] };
  }

  // 提取图片文件，并为缺少具体文件名的截图赋予规范时间戳文件名（保持原始二进制 100% 无损）
  const normalizedFiles = rawImageFiles.map((file, idx) => {
    const mime = (file.type || 'image/png').toLowerCase();
    const ext = MIME_TO_EXT[mime] || 'png';
    if (isGenericClipboardFilename(file.name)) {
      const newName = formatClipboardScreenshotFilename(now, ext, idx);
      return new File([file], newName, {
        type: file.type || `image/${ext}`,
        lastModified: file.lastModified || now.getTime(),
      });
    }
    return file;
  });

  return {
    shouldIntercept: true,
    files: normalizedFiles,
  };
}

/**
 * 判断当前 DOM 焦点元素是否为文本输入控件（<input> 文本类、<textarea> 或 contentEditable）
 */
export function isEditableTextElement(element: Element | null): boolean {
  if (!element) return false;
  const tagName = element.tagName.toUpperCase();
  if (tagName === 'TEXTAREA') return true;
  if (tagName === 'INPUT') {
    const inputType = (
      (element as HTMLInputElement).type || 'text'
    ).toLowerCase();
    const nonTextTypes = new Set([
      'button',
      'checkbox',
      'color',
      'file',
      'hidden',
      'image',
      'radio',
      'range',
      'reset',
      'submit',
    ]);
    return !nonTextTypes.has(inputType);
  }
  if ((element as HTMLElement).isContentEditable) return true;
  return false;
}
