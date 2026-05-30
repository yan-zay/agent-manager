<template>
  <nav class="side-nav">
    <div class="side-nav-header">AI-Factory Manager</div>
    <n-menu
      :value="currentRoute"
      :options="menuOptions"
      @update:value="navigate"
    />
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { NMenu } from 'naive-ui';
import type { MenuOption } from 'naive-ui';

const router = useRouter();
const route = useRoute();

const currentRoute = computed(() => route.path);

function navigate(key: string) {
  router.push(key);
}

const menuOptions: MenuOption[] = [
  { label: 'Dashboard', key: '/' },
  { label: 'Issues', key: '/issues' },
  { label: 'Workers', key: '/workers' },
  { label: 'Logs', key: '/logs' },
  { label: 'Settings', key: '/settings' },
  { label: 'New Requirement', key: '/requirements/new' },
];
</script>
