<template>
  <div class="chat-input-area">
    <div class="chat-input-wrapper">
      <el-input
        v-model="message"
        placeholder="输入消息发送给 A..."
        aria-label="输入消息发送给 A"
        :rows="2"
        type="textarea"
        resize="none"
        @keydown.enter.ctrl="handleSend"
      />
      <el-button type="primary" :disabled="!message.trim()" :loading="sending" @click="handleSend">
        发送
      </el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'

interface Props {
  sending?: boolean
}

defineProps<Props>()

const emit = defineEmits<{
  send: [message: string]
}>()

const message = ref('')

function handleSend() {
  if (!message.value.trim()) return
  emit('send', message.value.trim())
  message.value = ''
}
</script>

<style scoped>
.chat-input-area {
  padding: 12px 16px;
  background: #fff;
  border-top: 1px solid #e4e7ed;
  flex-shrink: 0;
}

.chat-input-wrapper {
  display: flex;
  gap: 8px;
  align-items: flex-end;
}

.chat-input-wrapper .el-textarea {
  flex: 1;
}
</style>
