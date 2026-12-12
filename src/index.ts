import { createMemoGraphController } from './runtime/controller';
import { createChronoWeaveAPI } from './runtime/openApi';
import { mountMemoGraphUI } from './ui/mount';
import { HostBridge, type ChatMessage } from './st/hostBridge';
import { disableManagedTruncationRegex, removeManagedTruncationRegex } from './st/truncator';

const controller = createMemoGraphController();
if (typeof controller.openApiReader === 'function') {
  const api = createChronoWeaveAPI(controller);
  globalThis.ChronoWeaveAPI = api;
  api.events.on('ready', () => {
    if (globalThis.ChronoWeaveAPI === api && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('chronoweave:api-ready', { detail: api }));
    }
  });
  api.events.on('disposed', event => {
    if (globalThis.ChronoWeaveAPI !== api) return;
    Reflect.deleteProperty(globalThis, 'ChronoWeaveAPI');
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('chronoweave:api-disposed', { detail: event }));
  });
}
const generateInterceptor = async (chat: ChatMessage[], _contextSize?: number, _abort?: (stopInterceptors: boolean) => void, type?: string) => {
  try { await controller.generateInterceptor(chat, type); }
  catch (error) { controller.reportError(error); controller.clearMemoryPrompt(); }
};
Object.assign(globalThis, { chronoweaveGenerateInterceptor: generateInterceptor, memographGenerateInterceptor: generateInterceptor });
let disabled = false;
let unmountUI: (() => void) | null = null;

if (typeof document !== 'undefined') {
  const mount = () => {
    if (disabled) return;
    unmountUI?.();
    unmountUI = mountMemoGraphUI(controller);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, { once: true }); else mount();
}
export { controller };
export { createChronoWeaveAPI };
export * from './types/openApi';
export { createMemoGraphController as createChronoWeaveController } from './runtime/controller';

export function onDisable(): void {
  disabled = true;
  unmountUI?.();
  unmountUI = null;
  disableManagedTruncationRegex(new HostBridge());
  controller.dispose();
}
export function onUninstall(): void {
  disabled = true;
  unmountUI?.();
  unmountUI = null;
  removeManagedTruncationRegex(new HostBridge());
  controller.dispose();
}
