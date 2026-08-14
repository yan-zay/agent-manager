<template>
  <div class="chat-messages" ref="messagesContainer">
    <div
      v-for="msg in messages"
      :key="msg.id"
      class="message-item"
      :class="[`message-${msg.role}`, `message-${msg.type}`]"
    >
      <!-- 头像 -->
      <div class="message-avatar" :class="`avatar-${msg.role}`">
        {{ getAvatarLabel(msg.role) }}
      </div>

      <!-- 消息内容 -->
      <div class="message-content">
        <!-- 消息头部 -->
        <div class="message-header">
          <span class="message-role">{{ getAgentLabel(msg.role) }}</span>
          <span class="message-time">{{ formatTime(msg.timestamp, 'datetime') }}</span>
          <el-button
            v-if="msg.content.length > 300 && msg.type !== 'system'"
            link
            type="primary"
            size="small"
            @click="$emit('toggleExpand', msg.id)"
          >
            {{ expandedMessages[msg.id] ? '收起' : '展开全部' }}
          </el-button>
        </div>

        <!-- 消息体 -->
        <div class="message-body" :class="{ 'system-body': msg.type === 'system' }">
          <!-- 系统消息 -->
          <div v-if="msg.type === 'system'" class="system-message">
            {{ msg.content }}
          </div>

          <!-- 思考过程 -->
          <div v-else-if="msg.type === 'thinking'" class="thinking-content">
            <div class="thinking-label">💭 思考过程</div>
            <div
              class="thinking-text markdown-body"
              :class="{ 'content-collapsed': !expandedMessages[msg.id] }"
              v-html="renderMarkdown(msg.id, msg.content)"
            ></div>
          </div>

          <!-- 方案 -->
          <div v-else-if="msg.type === 'plan'" class="plan-content">
            <div class="plan-label">📋 开发方案</div>
            <div
              class="plan-text markdown-body"
              :class="{ 'content-collapsed': !expandedMessages[msg.id] }"
              v-html="renderMarkdown(msg.id, msg.content)"
            ></div>
          </div>

          <!-- 审查意见 -->
          <div v-else-if="msg.type === 'review'" class="review-content">
            <div class="review-label">🔍 审查意见</div>
            <div
              class="review-text markdown-body"
              :class="{ 'content-collapsed': !expandedMessages[msg.id] }"
              v-html="renderMarkdown(msg.id, msg.content)"
            ></div>
          </div>

          <!-- 决策 -->
          <div v-else-if="msg.type === 'decision'" class="decision-content">
            <div class="decision-label">✅ 决策</div>
            <div
              class="decision-text markdown-body"
              :class="{ 'content-collapsed': !expandedMessages[msg.id] }"
              v-html="renderMarkdown(msg.id, msg.content)"
            ></div>
            <div v-if="msg.metadata?.adopted?.length" class="decision-details">
              <span class="adopted">采纳: {{ msg.metadata.adopted.join(', ') }}</span>
            </div>
            <div v-if="msg.metadata?.rejected?.length" class="decision-details">
              <span class="rejected">拒绝: {{ msg.metadata.rejected.join(', ') }}</span>
            </div>
          </div>

          <!-- 操作 -->
          <div v-else-if="msg.type === 'action'" class="action-content">
            <div class="action-label">⚡ 操作</div>
            <div
              class="action-text markdown-body"
              :class="{ 'content-collapsed': !expandedMessages[msg.id] }"
              v-html="renderMarkdown(msg.id, msg.content)"
            ></div>
          </div>

          <!-- 普通消息 -->
          <div
            v-else
            class="normal-content markdown-body"
            :class="{ 'content-collapsed': !expandedMessages[msg.id] }"
            v-html="renderMarkdown(msg.id, msg.content)"
          ></div>

          <!-- 底部收起按钮 -->
          <div
            v-if="msg.content.length > 300 && msg.type !== 'system' && expandedMessages[msg.id]"
            class="collapse-footer"
          >
            <el-button link type="primary" size="small" @click="$emit('toggleExpand', msg.id)">
              收起
            </el-button>
          </div>
        </div>
      </div>
    </div>

    <!-- 加载状态 -->
    <div v-if="generating" class="message-item message-A">
      <div class="message-avatar avatar-A">A</div>
      <div class="message-content">
        <div class="message-header">
          <span class="message-role">Agent A</span>
        </div>
        <div class="message-body">
          <div class="typing-indicator">
            <span></span>
            <span></span>
            <span></span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, shallowRef, watch } from 'vue'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { formatTime } from '../utils/format.js'
import { getAvatarLabel, getAgentLabel } from '../utils/status.js'
import type { ChatMessage } from '../types/task.js'

interface Props {
  messages: ChatMessage[]
  generating?: boolean
  expandedMessages: Record<string, boolean>
}

const props = defineProps<Props>()

// 消息容器 ref（模板中已绑定 ref="messagesContainer"）
const messagesContainer = ref<HTMLElement | null>(null)

// Markdown 渲染缓存（按消息 ID 缓存）
const markdownCache = shallowRef(new Map<string, string>())

// 当消息列表变化时清除缓存（deep: true 检测内容变化）
let cacheClearTimer: ReturnType<typeof setTimeout> | null = null
watch(
  () => props.messages,
  () => {
    // 防抖：避免频繁清除缓存
    if (cacheClearTimer) clearTimeout(cacheClearTimer)
    cacheClearTimer = setTimeout(() => {
      markdownCache.value = new Map()
    }, 100)
  },
  { deep: true }
)

defineEmits<{
  toggleExpand: [messageId: string]
}>()

// 配置 marked
marked.setOptions({
  breaks: true,
  gfm: true
})

/**
 * 渲染 Markdown 为 HTML（已清理，防止 XSS）
 * 使用缓存避免重复解析
 */
function renderMarkdown(messageId: string, content: string): string {
  if (!content) return ''

  // 检查缓存
  const cached = markdownCache.value.get(messageId)
  if (cached !== undefined) return cached

  let result: string
  try {
    const rawHtml = marked.parse(content) as string
    result = DOMPurify.sanitize(rawHtml, {
      ALLOWED_TAGS: [
        'h1',
        'h2',
        'h3',
        'h4',
        'h5',
        'h6',
        'p',
        'br',
        'hr',
        'ul',
        'ol',
        'li',
        'blockquote',
        'pre',
        'code',
        'table',
        'thead',
        'tbody',
        'tr',
        'th',
        'td',
        'a',
        'img',
        'strong',
        'em',
        'del',
        'ins',
        'div',
        'span'
      ],
      ALLOWED_ATTR: ['href', 'target', 'rel', 'src', 'alt', 'width', 'height', 'class', 'id'],
      ALLOW_DATA_ATTR: false
    })
  } catch (e) {
    console.warn('[MessageList] Markdown parse failed, falling back to plain text:', e)
    result = content
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;')
  }

  // 缓存结果
  markdownCache.value.set(messageId, result)
  return result
}

// getAvatarLabel 和 getAgentLabel 从 utils/status.js 导入

// 暴露滚动方法给父组件
defineExpose({
  scrollToTop() {
    messagesContainer.value?.scrollTo({ top: 0, behavior: 'smooth' })
  },
  scrollToBottom() {
    if (messagesContainer.value) {
      messagesContainer.value.scrollTo({
        top: messagesContainer.value.scrollHeight,
        behavior: 'smooth'
      })
    }
  }
})
</script>

<style scoped>
.chat-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 20px;
  padding-bottom: 40px;
  background: #f5f7fa;
  scrollbar-gutter: stable;
}

.message-item {
  display: flex;
  gap: 12px;
  margin-bottom: 20px;
}

.message-avatar {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 600;
  font-size: 16px;
  flex-shrink: 0;
}

.avatar-A {
  background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
  color: #fff;
}

.avatar-B {
  background: linear-gradient(135deg, #f093fb 0%, #f5576c 100%);
  color: #fff;
}

.avatar-C {
  background: linear-gradient(135deg, #4facfe 0%, #00f2fe 100%);
  color: #fff;
}

.avatar-human {
  background: #e6a23c;
  color: #fff;
}

.avatar-system {
  background: #909399;
  color: #fff;
}

.message-content {
  flex: 1;
  min-width: 0;
}

.message-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.message-role {
  font-weight: 600;
  font-size: 14px;
  color: #303133;
}

.message-time {
  font-size: 12px;
  color: #909399;
}

.message-body {
  background: #fff;
  padding: 12px 16px;
  border-radius: 8px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.05);
  font-size: 14px;
  line-height: 1.6;
  color: #303133;
}

.system-body {
  background: #f0f2f5;
  color: #606266;
  text-align: left;
  box-shadow: none;
  padding: 8px 12px;
}

.content-collapsed {
  max-height: 220px;
  overflow: hidden;
  position: relative;
}

.content-collapsed::after {
  content: '';
  position: absolute;
  bottom: 0;
  left: 0;
  right: 0;
  height: 30px;
  background: linear-gradient(transparent, white);
}

.collapse-footer {
  margin-top: 8px;
  text-align: center;
}

/* 消息类型样式 */
.message-system .message-body {
  background: #f0f2f5;
  color: #606266;
  text-align: left;
  box-shadow: none;
  padding: 8px 12px;
}

.message-thinking .message-body {
  border-left: 3px solid #e6a23c;
}

.message-plan .message-body {
  border-left: 3px solid #409eff;
}

.message-review .message-body {
  border-left: 3px solid #f56c6c;
}

.message-decision .message-body {
  border-left: 3px solid #67c23a;
}

/* 内容标签 */
.thinking-label,
.plan-label,
.review-label,
.decision-label,
.action-label {
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 8px;
  padding-bottom: 4px;
  border-bottom: 1px solid #ebeef5;
}

.thinking-label {
  color: #e6a23c;
}

.plan-label {
  color: #409eff;
}

.review-label {
  color: #f56c6c;
}

.decision-label {
  color: #67c23a;
}

.action-label {
  color: #909399;
}

/* 决策详情 */
.decision-details {
  margin-top: 8px;
  font-size: 12px;
}

.adopted {
  color: #67c23a;
}

.rejected {
  color: #f56c6c;
}

/* 打字指示器 */
.typing-indicator {
  display: flex;
  gap: 4px;
  padding: 8px 0;
}

.typing-indicator span {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #909399;
  animation: typing 1.4s infinite ease-in-out;
}

.typing-indicator span:nth-child(1) {
  animation-delay: -0.32s;
}

.typing-indicator span:nth-child(2) {
  animation-delay: -0.16s;
}

@keyframes typing {
  0%,
  80%,
  100% {
    transform: scale(0);
    opacity: 0.5;
  }
  40% {
    transform: scale(1);
    opacity: 1;
  }
}

/* Markdown 样式 */
.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3) {
  margin-top: 12px;
  margin-bottom: 8px;
  font-weight: 600;
}

.markdown-body :deep(p) {
  margin: 8px 0;
}

.markdown-body :deep(ul),
.markdown-body :deep(ol) {
  padding-left: 1.5em;
  margin: 8px 0;
}

.markdown-body :deep(code) {
  background: #f5f7fa;
  padding: 2px 4px;
  border-radius: 3px;
  font-family: monospace;
  font-size: 13px;
}

.markdown-body :deep(pre) {
  background: #f6f8fa;
  padding: 12px;
  border-radius: 6px;
  overflow-x: auto;
  margin: 8px 0;
}

.markdown-body :deep(pre code) {
  background: transparent;
  padding: 0;
}

.markdown-body :deep(blockquote) {
  border-left: 3px solid #dfe2e5;
  padding-left: 12px;
  color: #6a737d;
  margin: 8px 0;
}

.markdown-body :deep(table) {
  border-collapse: collapse;
  width: 100%;
  margin: 8px 0;
}

.markdown-body :deep(th),
.markdown-body :deep(td) {
  border: 1px solid #dfe2e5;
  padding: 6px 13px;
}

.markdown-body :deep(th) {
  background: #f6f8fa;
  font-weight: 600;
}

.markdown-body :deep(a) {
  color: #409eff;
  text-decoration: none;
}
</style>
