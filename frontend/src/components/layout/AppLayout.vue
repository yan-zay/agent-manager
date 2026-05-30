<template>
  <div class="app-layout">
    <SideNav />
    <main class="main-content">
      <slot />
    </main>
  </div>
</template>

<script setup lang="ts">
import SideNav from './SideNav.vue';
</script>
