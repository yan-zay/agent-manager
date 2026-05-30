<template>
  <n-config-provider :theme-overrides="themeOverrides">
    <n-message-provider>
      <div class="app-layout">
        <SideNav />
        <main class="main-content">
          <router-view />
        </main>
      </div>
    </n-message-provider>
  </n-config-provider>
</template>

<script setup lang="ts">
import SideNav from './components/layout/SideNav.vue';
import type { GlobalThemeOverrides } from 'naive-ui';

const themeOverrides: GlobalThemeOverrides = {
  Menu: {
    itemTextColor: '#94a3b8',
    itemTextColorHover: '#e2e8f0',
    itemTextColorActive: '#f1f5f9',
    itemTextColorActiveHover: '#f1f5f9',
    itemIconColor: '#64748b',
    itemIconColorHover: '#cbd5e1',
    itemIconColorActive: '#3b82f6',
    itemIconColorActiveHover: '#3b82f6',
    itemColorActive: 'rgba(59, 130, 246, 0.12)',
    itemColorHover: 'rgba(148, 163, 184, 0.08)',
    itemColorActiveHover: 'rgba(59, 130, 246, 0.15)',
    arrowColor: '#64748b',
    arrowColorHover: '#94a3b8',
    arrowColorActive: '#3b82f6',
    arrowColorActiveHover: '#3b82f6',
    fontSize: '13px',
    borderRadius: '6px',
  },
};
</script>
