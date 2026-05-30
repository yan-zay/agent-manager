<template>
  <AppLayout>
    <div class="page-header"><h1>New Requirement</h1></div>

    <n-card size="small" style="max-width:720px">
      <n-form>
        <n-form-item label="Title" required>
          <n-input v-model:value="title" placeholder="需求标题（如：ZTSB 用户 CRUD）" />
        </n-form-item>
        <n-form-item label="Description" required>
          <n-input v-model:value="content" type="textarea" :rows="12" placeholder="详细描述需求内容..." />
        </n-form-item>
        <n-button type="primary" @click="submit" :loading="submitting">
          Create Request File
        </n-button>
      </n-form>
      <n-alert v-if="resultMsg" :type="resultType" :title="resultMsg" style="margin-top:16px" />
    </n-card>
  </AppLayout>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import AppLayout from '../components/layout/AppLayout.vue';
import { useApi } from '../composables/useApi';

const api = useApi();
const title = ref('');
const content = ref('');
const submitting = ref(false);
const resultMsg = ref('');
const resultType = ref<'success' | 'error' | 'warning'>('success');

async function submit() {
  if (!title.value || !content.value) {
    resultMsg.value = '请填写标题和需求内容';
    resultType.value = 'warning';
    return;
  }
  submitting.value = true;
  try {
    const res = await api.createRequirement(title.value, content.value);
    if (res.success) {
      const data = res.data as Record<string, unknown>;
      resultMsg.value = (data.message as string || '文件已创建') + ` (${data.fileName})`;
      resultType.value = 'success';
      title.value = '';
      content.value = '';
    } else {
      resultMsg.value = res.error || '创建失败';
      resultType.value = 'error';
    }
  } catch (err) {
    resultMsg.value = err instanceof Error ? err.message : String(err);
    resultType.value = 'error';
  } finally {
    submitting.value = false;
  }
}
</script>
