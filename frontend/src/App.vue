<template>
  <el-config-provider :locale="zhCn">
    <div class="app-layout">
      <SideNav />
      <main class="main-content">
        <router-view />
      </main>
    </div>
  </el-config-provider>
</template>

<script setup lang="ts">
import zhCn from 'element-plus/dist/locale/zh-cn.mjs'
import SideNav from './components/layout/SideNav.vue'
</script>
