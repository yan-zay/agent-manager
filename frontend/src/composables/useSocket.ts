import { ref } from 'vue';
import { io, Socket } from 'socket.io-client';

const socket = ref<Socket | null>(null);
const connected = ref(false);
const owners = new Set<symbol>();
const handlerRegistry = new Map<string, Set<Function>>();

export function useSocket() {
  const owner = Symbol('socket-owner');

  function connect() {
    owners.add(owner);
    if (socket.value) return;

    socket.value = io('/', {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionAttempts: Infinity,
    });

    socket.value.on('connect', () => { connected.value = true; });
    socket.value.on('disconnect', () => { connected.value = false; });

    // Replay all tracked handlers onto the new socket
    for (const [event, handlers] of handlerRegistry) {
      for (const handler of handlers) {
        socket.value.on(event, handler as (...args: unknown[]) => void);
      }
    }
  }

  function disconnect() {
    owners.delete(owner);
    if (owners.size > 0) return;

    socket.value?.disconnect();
    socket.value = null;
    connected.value = false;
    // Keep handlerRegistry so reconnect can replay
  }

  function subscribe(event: string, data?: unknown) {
    socket.value?.emit(event, data);
  }

  function onEvent(event: string, handler: (...args: unknown[]) => void) {
    // Always track in the registry for persistence across reconnects
    let handlers = handlerRegistry.get(event);
    if (!handlers) {
      handlers = new Set();
      handlerRegistry.set(event, handlers);
    }
    handlers.add(handler);

    // Also bind to the live socket if available
    socket.value?.on(event, handler);
  }

  function offEvent(event: string, handler?: (...args: unknown[]) => void) {
    // Remove from registry
    const handlers = handlerRegistry.get(event);
    if (handlers) {
      if (handler) {
        handlers.delete(handler);
        if (handlers.size === 0) handlerRegistry.delete(event);
      } else {
        handlerRegistry.delete(event);
      }
    }

    // Remove from live socket
    socket.value?.off(event, handler);
  }

  return { socket, connected, connect, disconnect, subscribe, onEvent, offEvent };
}
