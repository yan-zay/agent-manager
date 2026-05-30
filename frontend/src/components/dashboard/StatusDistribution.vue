<template>
  <n-card title="Issue Pipeline" size="small">
    <n-table :single-line="true" size="small">
      <thead>
        <tr>
          <th>Status</th>
          <th style="text-align:right">Count</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in states" :key="item.workflow_state">
          <td>
            <n-tag :bordered="false" size="tiny" :type="stateColor(item.workflow_state)">
              {{ item.workflow_state }}
            </n-tag>
          </td>
          <td style="text-align:right">{{ item.cnt }}</td>
        </tr>
        <tr v-if="states.length === 0">
          <td colspan="2" style="text-align:center; color:#94a3b8">暂无数据</td>
        </tr>
      </tbody>
    </n-table>
  </n-card>
</template>

<script setup lang="ts">
defineProps<{
  states: Array<{ workflow_state: string; cnt: number }>;
}>();

function stateColor(s: string): 'default' | 'info' | 'success' | 'warning' | 'error' {
  const map: Record<string, 'default' | 'info' | 'success' | 'warning' | 'error'> = {
    'new': 'default', 'ready_dev': 'info', 'dev_ing': 'info', 'ready_review': 'info',
    'review_ing': 'info', 'changes_requested': 'warning', 'waiting_merge': 'success',
    'completed': 'default', 'blocked': 'error', 'cancelled': 'default',
  };
  return map[s] || 'default';
}
</script>
