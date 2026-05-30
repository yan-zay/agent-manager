<template>
  <n-message-provider>
    <div class="app-layout">
      <SideNav />
      <main class="main-content">
        <router-view />
      </main>
    </div>
  </n-message-provider>
</template>

<script setup lang="ts">
import SideNav from './components/layout/SideNav.vue';
</script>
