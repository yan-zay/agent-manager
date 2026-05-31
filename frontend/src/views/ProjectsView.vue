<template>
  <div>
    <div class="page-header">
      <h1>Projects</h1>
    </div>

    <n-spin :show="store.isLoading">
      <div v-if="store.error">
        <n-alert type="error" :title="store.error" />
      </div>

      <div v-else-if="store.projects.length === 0" class="empty-state">
        <div class="icon">📁</div>
        <p>暂无项目配置</p>
      </div>

      <n-grid v-else cols="1 m:2" responsive="screen" x-gap="12" y-gap="12">
        <n-grid-item v-for="p in store.projects" :key="p.project_id">
          <n-card size="small">
            <template #header>
              <n-space align="center" :size="8">
                <span style="font-weight:600">{{ p.project_id }}</span>
                <n-tag :bordered="false" size="tiny" type="info">
                  {{ p.display_name }}
                </n-tag>
              </n-space>
            </template>
            <n-descriptions :column="1" size="small" label-placement="left">
              <n-descriptions-item label="Repository">
                <n-a :href="`https://github.com/${p.github_repo}`" target="_blank">
                  {{ p.github_repo }}
                </n-a>
              </n-descriptions-item>
              <n-descriptions-item label="Branch">{{ p.default_branch }}</n-descriptions-item>
              <n-descriptions-item v-if="p.tech_profile?.language" label="Language">
                {{ p.tech_profile.language }}
              </n-descriptions-item>
              <n-descriptions-item v-if="p.tech_profile?.framework" label="Framework">
                {{ p.tech_profile.framework }}
              </n-descriptions-item>
              <n-descriptions-item v-if="p.tech_profile?.build_tool" label="Build Tool">
                {{ p.tech_profile.build_tool }}
              </n-descriptions-item>
            </n-descriptions>
          </n-card>
        </n-grid-item>
      </n-grid>
    </n-spin>
  </div>
</template>

<script setup lang="ts">
import { onMounted } from 'vue';
import { useProjectsStore } from '../stores/projects';

const store = useProjectsStore();

onMounted(() => {
  store.loadProjects();
});
</script>
