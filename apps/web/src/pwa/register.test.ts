import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  recheckReload,
  registerAppWorker,
  setReloadGuard,
  updateWaiting,
  watchRegistration,
  workerWanted,
} from './register.ts';

function fakeReg(waiting: ServiceWorker | null = null) {
  const handlers: Record<string, () => void> = {};
  return {
    reg: {
      waiting,
      installing: null as ServiceWorker | null,
      addEventListener: (type: string, fn: () => void) => {
        handlers[type] = fn;
      },
    },
    handlers,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  setReloadGuard(() => true);
});

describe('update banner', () => {
  it('is not offered for the very first install', () => {
    const w = { state: 'installed', addEventListener: vi.fn() } as unknown as ServiceWorker;
    const { reg, handlers } = fakeReg();
    watchRegistration(reg as unknown as ServiceWorkerRegistration, false);
    reg.installing = w;
    handlers.updatefound?.();
    const change = vi.mocked(w.addEventListener).mock.calls[0]?.[1] as () => void;
    change();
    expect(updateWaiting()).toBeNull();
  });

  it('is offered when a new worker finishes installing under a controlling one', () => {
    const w = {
      state: 'installing',
      addEventListener: vi.fn(),
      postMessage: vi.fn(),
    } as unknown as ServiceWorker;
    const { reg, handlers } = fakeReg();
    watchRegistration(reg as unknown as ServiceWorkerRegistration, true);
    reg.installing = w;
    handlers.updatefound?.();
    const change = vi.mocked(w.addEventListener).mock.calls[0]?.[1] as () => void;
    change();
    expect(updateWaiting()).toBeNull();
    (w as { state: string }).state = 'installed';
    change();
    expect(updateWaiting()).toBe(w);
  });

  it('is offered for a version that was already on its way when the page began to listen', () => {
    setReloadGuard(() => false);
    const w = {
      state: 'installed',
      addEventListener: vi.fn(),
      postMessage: vi.fn(),
    } as unknown as ServiceWorker;
    const { reg } = fakeReg();
    reg.installing = w;
    watchRegistration(reg as unknown as ServiceWorkerRegistration, true);
    expect(updateWaiting()).not.toBe(w);
    const change = vi.mocked(w.addEventListener).mock.calls[0]?.[1] as () => void;
    change();
    expect(updateWaiting()).toBe(w);
    // Nothing of it is left waiting for a safe moment in the next test.
    setReloadGuard(() => true);
    recheckReload();
  });

  it('reloads once when the new worker takes over, and not on the first claim', async () => {
    const listeners: Record<string, () => void> = {};
    const reg = fakeReg().reg;
    const container = (controller: object | null) => ({
      controller,
      register: vi.fn().mockResolvedValue(reg),
      addEventListener: (type: string, fn: () => void) => {
        listeners[type] = fn;
      },
    });
    const reload = vi.fn();
    await registerAppWorker({ container: container(null) as never, reload });
    listeners.controllerchange?.();
    expect(reload).not.toHaveBeenCalled();
    await registerAppWorker({ container: container({}) as never, reload });
    listeners.controllerchange?.();
    listeners.controllerchange?.();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('applies a waiting version by itself when nothing can be lost', () => {
    const postMessage = vi.fn();
    const worker = { postMessage } as unknown as ServiceWorker;
    const { reg } = fakeReg(worker);
    watchRegistration(reg as unknown as ServiceWorkerRegistration, true);
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('holds a waiting version while a compose window is open, and applies it once it is closed', () => {
    let open = true;
    setReloadGuard(() => !open);
    const postMessage = vi.fn();
    const worker = { postMessage } as unknown as ServiceWorker;
    const { reg } = fakeReg(worker);
    watchRegistration(reg as unknown as ServiceWorkerRegistration, true);
    recheckReload();
    expect(postMessage).not.toHaveBeenCalled();
    open = false;
    recheckReload();
    expect(postMessage).toHaveBeenCalledTimes(1);
    recheckReload();
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it('holds the reload of a takeover started elsewhere while a window is open', async () => {
    let open = true;
    setReloadGuard(() => !open);
    const listeners: Record<string, () => void> = {};
    const reload = vi.fn();
    await registerAppWorker({
      container: {
        controller: {},
        register: vi.fn().mockResolvedValue(fakeReg().reg),
        addEventListener: (type: string, fn: () => void) => {
          listeners[type] = fn;
        },
      } as never,
      reload,
    });
    listeners.controllerchange?.();
    expect(reload).not.toHaveBeenCalled();
    open = false;
    recheckReload();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('registers /sw.js on the whole site, never from cache', async () => {
    const register = vi.fn().mockResolvedValue(fakeReg().reg);
    await registerAppWorker({
      container: { controller: null, register, addEventListener: vi.fn() } as never,
      reload: vi.fn(),
    });
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/', updateViaCache: 'none' });
  });

  it('only registers in a production build with worker support', () => {
    expect(workerWanted('production', true)).toBe(true);
    expect(workerWanted('mock', true)).toBe(false);
    expect(workerWanted('development', true)).toBe(false);
    expect(workerWanted('production', false)).toBe(false);
  });
});
