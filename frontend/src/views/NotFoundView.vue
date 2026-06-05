<template>
  <div class="not-found">
    <h1>404</h1>
    <p>Page not found</p>
    <router-link to="/">Go to Dashboard</router-link>
  </div>
</template>

<script setup lang="ts">
</script>

<style scoped>
.not-found {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 60vh;
  gap: 1rem;
}

.not-found h1 {
  font-size: 4rem;
  margin: 0;
  color: #999;
}

.not-found p {
  font-size: 1.2rem;
  color: #666;
}
</style>
