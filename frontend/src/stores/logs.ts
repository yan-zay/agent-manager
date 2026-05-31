import { defineStore } from 'pinia';
import { ref } from 'vue';

export interface LogLine {
  id?: number;
  timestamp: string;
  level: 'error' | 'warn' | 'info';
  worker: string;
  raw: string;
}

export const useLogsStore = defineStore('logs', () => {
  const lines = ref<LogLine[]>([]);
  const maxLines = 5000;
  const autoScroll = ref(true);
  let nextLineId = 1;

  function addLine(line: LogLine) {
    lines.value.push({ ...line, id: nextLineId++ });
    if (lines.value.length > maxLines) {
      lines.value = lines.value.slice(-maxLines);
    }
  }

  function clearLines() {
    lines.value = [];
  }

  return { lines, maxLines, autoScroll, addLine, clearLines };
});
