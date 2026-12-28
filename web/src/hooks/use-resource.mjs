import { useCallback, useEffect, useRef, useState } from 'react';

const INITIAL_STATE = { status: 'idle', data: null, error: null };

/**
 * 加载服务端资源：loader({ signal }) → Promise<AppResult>。
 * 依赖变化或卸载时中止旧请求；CANCELLED 不进入错误态；返回 reload() 供错误态重试。
 */
export function useResource(loader, deps) {
  const [state, setState] = useState(INITIAL_STATE);
  const [nonce, setNonce] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setState({ status: 'loading', data: null, error: null });
    Promise.resolve()
      .then(() => loaderRef.current({ signal: controller.signal }))
      .then((result) => {
        if (!active) return;
        if (result && result.ok === true) {
          setState({ status: 'ok', data: result.data, error: null });
          return;
        }
        const error = result && result.error ? result.error : { code: 'INTERNAL', message: '操作失败，请稍后重试', retryable: false };
        if (error.code === 'CANCELLED') return;
        setState({ status: 'error', data: null, error });
      })
      .catch(() => {
        if (!active) return;
        setState({ status: 'error', data: null, error: { code: 'INTERNAL', message: '操作失败，请稍后重试', retryable: false } });
      });
    return () => {
      active = false;
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  const reload = useCallback(() => setNonce((value) => value + 1), []);
  return { status: state.status, data: state.data, error: state.error, reload };
}
