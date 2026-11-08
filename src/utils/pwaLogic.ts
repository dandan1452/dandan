export const CACHE_PREFIX = 'evidence-organizer-';
export const PWA_CACHE_PREFIX = CACHE_PREFIX;
export const PWA_CACHE_VERSION = 'v0.2.2';
export const CURRENT_CACHE_NAME = `${CACHE_PREFIX}${PWA_CACHE_VERSION}`;

/**
 * 修复 B：检测当前是否运行于 Tauri v2 桌面客户端环境
 */
export function isTauriDesktopEnv(
  win?: {
    __TAURI_INTERNALS__?: unknown;
    __TAURI__?: unknown;
    location?: { protocol?: string; hostname?: string };
  } | null
): boolean {
  if (!win) return false;
  if (Boolean(win.__TAURI_INTERNALS__) || Boolean(win.__TAURI__)) return true;
  const protocol = win.location?.protocol || '';
  const hostname = win.location?.hostname || '';
  return protocol === 'tauri:' || hostname === 'tauri.localhost';
}

/**
 * 修复 2：筛选出需要清理的本应用旧版本缓存名称列表
 * 仅当 name.startsWith(CACHE_PREFIX) && name !== currentCacheName 时才纳入待清理列表！
 * 对于不以 'evidence-organizer-' 开头的同源其他应用缓存（如 'legacy-other-cache' 或 'other-app-v1'），必须原样保留，绝不删除！
 */
export function getObsoleteCacheNames(
  existingCacheNames: string[],
  currentCacheName: string = CURRENT_CACHE_NAME
): string[] {
  return existingCacheNames.filter(
    (name) => name.startsWith(CACHE_PREFIX) && name !== currentCacheName
  );
}

/**
 * 修复 3：严格收敛同源 GET 缓存范围（禁止缓存开发源码、Vite 内部模块或无关请求）
 * - 明确排除：/@*, /src/*, /node_modules/*, 含 __vite, 或以 .map / .ts / .tsx 结尾的路径
 * - 仅允许缓存：/, /index.html, /manifest.webmanifest, /assets/*, /icons/* 或显式位于 precacheSet 中的路径
 */
export function shouldCacheSameOriginAsset(
  pathname: string,
  precacheSet?: Set<string>
): boolean {
  const cleanPath = (pathname || '').trim();
  if (!cleanPath.startsWith('/')) {
    return false;
  }

  if (
    cleanPath.startsWith('/@') ||
    cleanPath.startsWith('/src/') ||
    cleanPath.startsWith('/node_modules/') ||
    cleanPath.includes('__vite') ||
    cleanPath.endsWith('.map') ||
    cleanPath.endsWith('.ts') ||
    cleanPath.endsWith('.tsx')
  ) {
    return false;
  }

  if (
    cleanPath === '/' ||
    cleanPath === '/index.html' ||
    cleanPath === '/manifest.webmanifest' ||
    cleanPath.startsWith('/assets/') ||
    cleanPath.startsWith('/icons/')
  ) {
    return true;
  }

  if (precacheSet && precacheSet.has(cleanPath)) {
    return true;
  }

  return false;
}

/**
 * 判断 Service Worker 是否应当拦截并缓存指定请求（仅拦截同源且符合白名单的 GET 请求）
 */
export function shouldInterceptPwaRequest(
  requestUrl: string,
  currentOrigin: string,
  method: string,
  precacheSet?: Set<string>
): boolean {
  if ((method || '').toUpperCase() !== 'GET') {
    return false;
  }
  try {
    const parsed = new URL(requestUrl);
    if (parsed.origin !== currentOrigin) {
      return false;
    }
    return shouldCacheSameOriginAsset(parsed.pathname, precacheSet);
  } catch {
    return false;
  }
}

/**
 * 规范化构建产物相对路径为 Service Worker 预缓存 URL 列表
 */
export function normalizePrecacheAssets(relativeFilePaths: string[]): string[] {
  const assetSet = new Set<string>(['/', '/index.html']);
  for (const rawPath of relativeFilePaths) {
    const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || normalized === 'sw.js') continue;
    assetSet.add(`/${normalized}`);
  }
  return Array.from(assetSet).sort();
}

/**
 * 校验 PNG 二进制头部 Magic Bytes (\x89PNG\r\n\x1a\n) 与 IHDR 块宽高尺寸
 */
export function verifyPngBinaryHeader(bytes: Uint8Array): {
  valid: boolean;
  width: number;
  height: number;
  reason?: string;
} {
  if (!bytes || bytes.byteLength < 24) {
    return {
      valid: false,
      width: 0,
      height: 0,
      reason: '文件字节长度不足 24 字节，不是合法 PNG',
    };
  }

  const expectedMagic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < expectedMagic.length; i++) {
    if (bytes[i] !== expectedMagic[i]) {
      return {
        valid: false,
        width: 0,
        height: 0,
        reason: 'PNG Magic Bytes 签名不匹配',
      };
    }
  }

  const chunkType = String.fromCharCode(
    bytes[12],
    bytes[13],
    bytes[14],
    bytes[15]
  );
  if (chunkType !== 'IHDR') {
    return {
      valid: false,
      width: 0,
      height: 0,
      reason: `首块类型不是 IHDR，实际为 ${chunkType}`,
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);

  if (width <= 0 || height <= 0) {
    return {
      valid: false,
      width,
      height,
      reason: 'IHDR 宽高尺寸无效',
    };
  }

  return {
    valid: true,
    width,
    height,
  };
}

/**
 * 校验 Windows ICO 二进制头部（前 4 字节必须为 00 00 01 00，且包含至少 1 个图像条目）
 */
export function verifyIcoBinaryHeader(bytes: Uint8Array): {
  valid: boolean;
  imageCount: number;
  reason?: string;
} {
  if (!bytes || bytes.byteLength < 22) {
    return {
      valid: false,
      imageCount: 0,
      reason: 'ICO 文件字节数不足 22 字节',
    };
  }

  if (
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x00 ||
    bytes[2] !== 0x01 ||
    bytes[3] !== 0x00
  ) {
    return {
      valid: false,
      imageCount: 0,
      reason: 'ICO Magic Bytes 头部不匹配（需为 00 00 01 00）',
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const imageCount = view.getUint16(4, true);
  if (imageCount < 1) {
    return {
      valid: false,
      imageCount,
      reason: 'ICO 图像条目数量必须 >= 1',
    };
  }

  return {
    valid: true,
    imageCount,
  };
}
