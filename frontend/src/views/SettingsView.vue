<template>
  <AppLayout>
    <div class="page-header"><h1>Settings</h1></div>
    <n-card title="Environment" size="small">
      <n-descriptions :column="1" size="small" bordered>
        <n-descriptions-item label="Backend">http://localhost:3001</n-descriptions-item>
        <n-descriptions-item label="Frontend Proxy">Vite dev server → localhost:3001</n-descriptions-item>
        <n-descriptions-item label="Database">MySQL ai_factory</n-descriptions-item>
      </n-descriptions>
    </n-card>
  </AppLayout>
</template>

<script setup lang="ts">
import AppLayout from '../components/layout/AppLayout.vue';
</script>
