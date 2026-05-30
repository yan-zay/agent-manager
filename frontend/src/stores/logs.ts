import { defineStore } from 'pinia';
import { ref } from 'vue';
import { useApi } from '../composables/useApi';

export interface LogLine {
  id?: number;
  timestamp: string;
  level: 'error' | 'warn' | 'info';
  worker: string;
  raw: string;
}

export const useLogsStore = defineStore('logs', () => {
  const logFiles = ref<unknown[]>([]);
  const lines = ref<LogLine[]>([]);
  const maxLines = 5000;
  const isLoading = ref(false);
  const error = ref<string | null>(null);
  const autoScroll = ref(true);
  const api = useApi();
  let nextLineId = 1;

  async function loadFiles() {
    const res = await api.getLogFiles();
    if (res.success) logFiles.value = (res.data as unknown[]) || [];
  }

  function addLine(line: LogLine) {
    lines.value.push({ ...line, id: nextLineId++ });
    if (lines.value.length > maxLines) {
      lines.value = lines.value.slice(-maxLines);
    }
  }

  function clearLines() {
    lines.value = [];
  }

  return { logFiles, lines, maxLines, isLoading, error, autoScroll, loadFiles, addLine, clearLines };
});
