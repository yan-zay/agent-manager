<template>
  <n-config-provider :theme-overrides="themeOverrides">
    <nav class="side-nav">
      <div class="side-nav-header">
        <div class="header-icon">⚙</div>
        <div class="header-text">
          <div class="header-title">AI-Factory</div>
          <div class="header-sub">Manager</div>
        </div>
      </div>
      <n-menu
        :value="currentRoute"
        :options="menuOptions"
        :root-indent="20"
        :indent="20"
        @update:value="navigate"
      />
      <div class="side-nav-footer">
        <div class="footer-dot" :class="backendOk ? 'dot-ok' : 'dot-err'"></div>
        <span>{{ backendOk ? 'Backend connected' : 'Backend offline' }}</span>
      </div>
    </nav>
  </n-config-provider>
</template>

<script setup lang="ts">
import { computed, h, ref, onMounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import { NMenu, NIcon, NConfigProvider } from 'naive-ui';
import type { MenuOption, GlobalThemeOverrides } from 'naive-ui';

const router = useRouter();
const route = useRoute();
const backendOk = ref(false);

const currentRoute = computed(() => route.path);

function navigate(key: string) {
  router.push(key);
}

// Icons as render functions
function renderIcon(emoji: string) {
  return () => h('span', { style: 'font-size: 18px; margin-right: 4px;' }, emoji);
}

const menuOptions: MenuOption[] = [
  { label: 'Dashboard', key: '/', icon: renderIcon('📊') },
  { label: 'Issues', key: '/issues', icon: renderIcon('📋') },
  { label: 'Workers', key: '/workers', icon: renderIcon('🖥️') },
  { label: 'Logs', key: '/logs', icon: renderIcon('📄') },
  { label: 'Settings', key: '/settings', icon: renderIcon('⚙') },
  { label: 'New Requirement', key: '/requirements/new', icon: renderIcon('✏️') },
];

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

onMounted(async () => {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    backendOk.value = data?.success === true;
  } catch {
    backendOk.value = false;
  }
});
</script>

<style scoped>
.side-nav {
  width: 220px;
  background: #0f172a;
  color: #94a3b8;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid #1e293b;
}

.side-nav-header {
  padding: 20px 20px 16px;
  display: flex;
  align-items: center;
  gap: 12px;
  border-bottom: 1px solid #1e293b;
}

.header-icon {
  font-size: 24px;
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(59, 130, 246, 0.15);
  border-radius: 8px;
}

.header-text {
  display: flex;
  flex-direction: column;
}

.header-title {
  font-size: 15px;
  font-weight: 700;
  color: #e2e8f0;
  letter-spacing: 0.5px;
}

.header-sub {
  font-size: 11px;
  color: #64748b;
  font-weight: 500;
  letter-spacing: 1px;
  text-transform: uppercase;
}

.side-nav-footer {
  padding: 12px 20px;
  border-top: 1px solid #1e293b;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: #475569;
}

.footer-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.dot-ok {
  background: #22c55e;
  box-shadow: 0 0 6px rgba(34, 197, 94, 0.4);
}

.dot-err {
  background: #ef4444;
  box-shadow: 0 0 6px rgba(239, 68, 68, 0.4);
}
</style>
