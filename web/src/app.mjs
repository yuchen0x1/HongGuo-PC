// 浏览器端应用装配（只在浏览器/主入口调用；模块顶层不访问 localStorage/window）。
import { createApiClient } from './platform/web/api-client.mjs';
import { createSafeStorage } from './platform/web/storage.mjs';
import { createLibraryStore } from './state/library-store.mjs';
import { createSettingsStore } from './state/settings-store.mjs';
import { createProgressStore } from './state/progress-store.mjs';
import { createWebServices } from './services.mjs';

export function createWebApp() {
  const storage = createSafeStorage();
  const library = createLibraryStore({ storage });
  const settings = createSettingsStore({ storage });
  const progress = createProgressStore({ storage });
  const api = createApiClient({ baseUrl: '' });
  const services = createWebServices({ api, library, settings, progress });
  return { storage, library, settings, progress, api, services };
}
