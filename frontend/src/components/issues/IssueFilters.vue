<template>
  <n-space :size="12" align="center">
    <n-select v-model:value="filters.state" :options="stateOptions" placeholder="All States" clearable style="width:160px" size="small" />
    <n-select v-model:value="filters.priority" :options="priorityOptions" placeholder="All Priorities" clearable style="width:140px" size="small" />
    <n-input v-model:value="filters.search" placeholder="Search title..." clearable style="width:200px" size="small" />
    <n-button size="small" type="primary" @click="emitSearch">Search</n-button>
    <n-button size="small" @click="reset">Reset</n-button>
  </n-space>
</template>

<script setup lang="ts">
import { reactive } from 'vue';

const emit = defineEmits<{ search: [filters: Record<string, string>] }>();

const filters = reactive({ state: '', priority: '', search: '' });

const stateOptions = [
  { label: 'new', value: 'new' }, { label: 'ready_dev', value: 'ready_dev' },
  { label: 'dev_ing', value: 'dev_ing' }, { label: 'ready_review', value: 'ready_review' },
  { label: 'review_ing', value: 'review_ing' }, { label: 'changes_requested', value: 'changes_requested' },
  { label: 'waiting_merge', value: 'waiting_merge' }, { label: 'completed', value: 'completed' },
  { label: 'blocked', value: 'blocked' }, { label: 'cancelled', value: 'cancelled' },
];

const priorityOptions = [
  { label: 'P0', value: 'P0' }, { label: 'P1', value: 'P1' },
  { label: 'P2', value: 'P2' }, { label: 'P3', value: 'P3' },
];

function emitSearch() {
  const result: Record<string, string> = {};
  if (filters.state) result.state = filters.state;
  if (filters.priority) result.priority = filters.priority;
  if (filters.search) result.search = filters.search;
  emit('search', result);
}

function reset() {
  filters.state = ''; filters.priority = ''; filters.search = '';
  emit('search', {});
}
</script>
