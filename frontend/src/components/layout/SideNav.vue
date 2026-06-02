<template>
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
</template>

<script setup lang="ts">
import { computed, h, ref, onMounted, onUnmounted } from 'vue';
import { useRouter, useRoute } from 'vue-router';
import type { MenuOption } from 'naive-ui';
import { useApi } from '../../composables/useApi';

const router = useRouter();
const route = useRoute();
const api = useApi();
const backendOk = ref(false);
let healthTimer: ReturnType<typeof setInterval> | null = null;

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
  { label: 'Dispatcher', key: '/dispatcher', icon: renderIcon('🚀') },
  { label: 'Preflight', key: '/preflight', icon: renderIcon('✅') },
  { label: 'Issues', key: '/issues', icon: renderIcon('📋') },
  { label: 'Workers', key: '/workers', icon: renderIcon('🖥️') },
  { label: 'Alerts', key: '/alerts', icon: renderIcon('🔔') },
  { label: 'Projects', key: '/projects', icon: renderIcon('📁') },
  { label: 'Logs', key: '/logs', icon: renderIcon('📄') },
  { label: 'Requirements', key: '/requirements', icon: renderIcon('📝') },
  { label: 'Settings', key: '/settings', icon: renderIcon('⚙') },
];

async function checkHealth() {
  try {
    const data = await api.health();
    backendOk.value = data?.success === true;
  } catch {
    backendOk.value = false;
  }
}

onMounted(() => {
  checkHealth();
  healthTimer = setInterval(checkHealth, 30000);
});

onUnmounted(() => {
  if (healthTimer) {
    clearInterval(healthTimer);
    healthTimer = null;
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

@media (max-width: 720px) {
  .side-nav {
    width: 72px;
  }

  .side-nav-header {
    padding: 16px;
    justify-content: center;
  }

  .header-text,
  .side-nav-footer span,
  :deep(.n-menu-item-content-header) {
    display: none;
  }

  .side-nav-footer {
    justify-content: center;
    padding: 12px;
  }

  :deep(.n-menu-item-content) {
    padding-left: 24px !important;
  }
}
</style>
