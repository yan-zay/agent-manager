<template>
  <div class="side-nav">
    <div class="side-nav-header">
      <div class="header-icon" aria-hidden="true">⚙</div>
      <div class="header-text">
        <div class="header-title">AI-Factory</div>
        <div class="header-sub">Manager</div>
      </div>
    </div>
    <el-menu :default-active="currentRoute" class="side-nav-menu" @select="navigate">
      <el-menu-item index="/" aria-label="任务控制台" title="任务控制台">
        <el-icon><Aim /></el-icon>
        <span>任务控制台</span>
      </el-menu-item>
      <el-menu-item index="/settings" aria-label="设置" title="设置">
        <el-icon><Setting /></el-icon>
        <span>设置</span>
      </el-menu-item>
    </el-menu>
    <div
      class="side-nav-footer"
      role="status"
      :aria-label="backendOk ? '后端已连接' : '后端离线'"
      :title="backendOk ? '后端已连接' : '后端离线'"
    >
      <div class="footer-dot" :class="backendOk ? 'dot-ok' : 'dot-err'"></div>
      <span>{{ backendOk ? '后端已连接' : '后端离线' }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onUnmounted } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { Aim, Setting } from '@element-plus/icons-vue'
import { useApi } from '../../composables/useApi'

const router = useRouter()
const route = useRoute()
const api = useApi()
const backendOk = ref(false)
let healthTimer: ReturnType<typeof setInterval> | null = null

const currentRoute = computed(() => route.path)

function navigate(key: string) {
  router.push(key)
}

async function checkHealth() {
  try {
    const data = await api.health()
    backendOk.value = data?.success === true
  } catch {
    backendOk.value = false
  }
}

onMounted(() => {
  checkHealth()
  healthTimer = setInterval(checkHealth, 30000)
})

onUnmounted(() => {
  if (healthTimer) {
    clearInterval(healthTimer)
    healthTimer = null
  }
})
</script>

<style scoped>
.side-nav {
  width: 220px;
  background: #304156;
  color: #bfcbd9;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid #304156;
}

.side-nav-header {
  padding: 20px 20px 16px;
  display: flex;
  align-items: center;
  gap: 12px;
  border-bottom: 1px solid #3a4a5c;
}

.header-icon {
  font-size: 24px;
  width: 36px;
  height: 36px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(64, 158, 255, 0.15);
  border-radius: 8px;
}

.header-text {
  display: flex;
  flex-direction: column;
}

.header-title {
  font-size: 15px;
  font-weight: 700;
  color: #fff;
  letter-spacing: 0.5px;
}

.header-sub {
  font-size: 11px;
  color: #8a9aae;
  font-weight: 500;
  letter-spacing: 1px;
  text-transform: uppercase;
}

.side-nav-menu {
  flex: 1;
  border-right: none;
  background-color: transparent;
}

.side-nav-menu .el-menu-item {
  color: #bfcbd9;
  background-color: transparent;
}

.side-nav-menu .el-menu-item:hover {
  background-color: rgba(64, 158, 255, 0.1);
  color: #fff;
}

.side-nav-menu .el-menu-item.is-active {
  background-color: rgba(64, 158, 255, 0.2);
  color: #409eff;
}

.side-nav-footer {
  padding: 12px 20px;
  border-top: 1px solid #3a4a5c;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: #8a9aae;
}

.footer-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
}

.dot-ok {
  background: #67c23a;
  box-shadow: 0 0 6px rgba(103, 194, 58, 0.4);
}

.dot-err {
  background: #f56c6c;
  box-shadow: 0 0 6px rgba(245, 108, 108, 0.4);
}

@media (max-width: 720px) {
  .side-nav {
    width: 72px;
  }

  .side-nav-header {
    padding: 16px;
    justify-content: center;
  }

  .header-text {
    display: none;
  }

  .side-nav-footer span {
    display: none;
  }

  .side-nav-footer {
    justify-content: center;
    padding: 12px;
  }

  :deep(.el-menu-item span) {
    display: none;
  }

  :deep(.el-menu-item) {
    padding-left: 24px !important;
  }
}
</style>
