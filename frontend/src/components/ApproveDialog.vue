<template>
  <el-dialog v-model="visible" title="人工确认" width="500px">
    <el-form :model="form" label-width="100px">
      <el-form-item label="是否批准">
        <el-radio-group v-model="form.approved">
          <el-radio :value="true">批准</el-radio>
          <el-radio :value="false">拒绝</el-radio>
        </el-radio-group>
      </el-form-item>
      <el-form-item label="反馈意见">
        <el-input v-model="form.feedback" type="textarea" placeholder="请输入反馈意见" />
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="loading" @click="handleApprove">确认</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'

interface Props {
  modelValue: boolean
  loading?: boolean
}

const props = defineProps<Props>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  approve: [data: { approved: boolean; feedback: string }]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: value => emit('update:modelValue', value),
})

const form = ref({
  approved: true,
  feedback: '',
})

function handleApprove() {
  emit('approve', {
    approved: form.value.approved,
    feedback: form.value.feedback,
  })
  // 重置表单
  form.value = { approved: true, feedback: '' }
}
</script>
