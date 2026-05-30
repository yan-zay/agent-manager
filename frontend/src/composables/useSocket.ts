import { ref } from 'vue';
import { io, Socket } from 'socket.io-client';

const socket = ref<Socket | null>(null);
const connected = ref(false);

export function useSocket() {
  function connect() {
    if (socket.value?.connected) return;

    socket.value = io('/', {
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionAttempts: Infinity,
    });

    socket.value.on('connect', () => { connected.value = true; });
    socket.value.on('disconnect', () => { connected.value = false; });
  }

  function disconnect() {
    socket.value?.disconnect();
    socket.value = null;
    connected.value = false;
  }

  function subscribe(event: string, data?: unknown) {
    socket.value?.emit(event, data);
  }

  function onEvent(event: string, handler: (...args: unknown[]) => void) {
    socket.value?.on(event, handler);
  }

  function offEvent(event: string, handler?: (...args: unknown[]) => void) {
    socket.value?.off(event, handler);
  }

  return { socket, connected, connect, disconnect, subscribe, onEvent, offEvent };
}
