import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { isTauriDesktopEnv } from './utils/pwaLogic';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  if (isTauriDesktopEnv(window as unknown as Record<string, unknown>)) {
    // 修复 B：在 Tauri 桌面客户端环境下绝不注册 Service Worker，并主动注销已有 SW 防止升级缓存卡死
    navigator.serviceWorker
      .getRegistrations()
      .then((registrations) => {
        for (const reg of registrations) {
          void reg.unregister();
        }
      })
      .catch(() => {
        // ignore
      });
  } else {
    // 普通浏览器环境：使用相对路径注册 Service Worker
    window.addEventListener('load', () => {
      const swPath = new URL('./sw.js', window.location.href).pathname;
      navigator.serviceWorker.register(swPath).catch(() => {
        // 在受限的沙箱预览环境若无法注册 SW，静默忽略以保障主流程离线可用
      });
    });
  }
}

createRoot(document.getElementById('root')!).render(<App />);
