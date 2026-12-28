import { useSyncExternalStore } from 'react';

// 订阅本机 store（library / settings / progress）：store 的 subscribe/getSnapshot 为闭包稳定引用。
export function useStore(store) {
  return useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
}
