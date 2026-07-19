<template>
  <div v-if="planVersions.length > 1" class="plan-diff">
    <div class="plan-diff-header">
      <span>方案版本对比</span>
      <div class="version-select">
        <el-select v-model="leftVersion" size="small" placeholder="版本 A" style="width: 100px">
          <el-option
            v-for="v in planVersions"
            :key="v.version"
            :label="`v${v.version}`"
            :value="v.version"
          />
        </el-select>
        <span class="vs-text">vs</span>
        <el-select v-model="rightVersion" size="small" placeholder="版本 B" style="width: 100px">
          <el-option
            v-for="v in planVersions"
            :key="v.version"
            :label="`v${v.version}`"
            :value="v.version"
          />
        </el-select>
      </div>
    </div>
    <div class="plan-diff-content">
      <div class="diff-panel">
        <div class="diff-label">v{{ leftVersion }}</div>
        <div class="diff-lines">
          <div v-for="(line, idx) in diffLines" :key="idx" class="diff-line" :class="line.type">
            <span class="line-num">{{ line.leftNum }}</span>
            <span class="line-content">{{ line.leftText }}</span>
          </div>
        </div>
      </div>
      <div class="diff-panel">
        <div class="diff-label">v{{ rightVersion }}</div>
        <div class="diff-lines">
          <div v-for="(line, idx) in diffLines" :key="idx" class="diff-line" :class="line.type">
            <span class="line-num">{{ line.rightNum }}</span>
            <span class="line-content">{{ line.rightText }}</span>
          </div>
        </div>
      </div>
    </div>
    <div v-if="finalPlan" class="final-plan">
      <div class="final-plan-header">最终方案</div>
      <div class="final-plan-content">{{ finalPlan.content }}</div>
      <div v-if="finalPlan.adoptedSuggestions.length > 0" class="plan-adopted">
        <span class="label">采纳：</span>
        <el-tag v-for="s in finalPlan.adoptedSuggestions" :key="s" type="success" size="small">{{
          s
        }}</el-tag>
      </div>
      <div v-if="finalPlan.rejectedSuggestions.length > 0" class="plan-rejected">
        <span class="label">拒绝：</span>
        <el-tag v-for="s in finalPlan.rejectedSuggestions" :key="s" type="danger" size="small">{{
          s
        }}</el-tag>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'

interface PlanVersion {
  version: number
  content: string
  author: string
  timestamp: string | Date
}

interface FinalPlan {
  content: string
  adoptedSuggestions: string[]
  rejectedSuggestions: string[]
}

const props = defineProps<{
  planVersions: PlanVersion[]
  finalPlan?: FinalPlan | null
}>()

const leftVersion = ref(props.planVersions.length > 0 ? props.planVersions[0].version : 1)
const rightVersion = ref(
  props.planVersions.length > 1 ? props.planVersions[props.planVersions.length - 1].version : 1
)

const leftContent = computed(() => {
  const v = props.planVersions.find(p => p.version === leftVersion.value)
  return v?.content || '无内容'
})

const rightContent = computed(() => {
  const v = props.planVersions.find(p => p.version === rightVersion.value)
  return v?.content || '无内容'
})

interface DiffLine {
  type: 'equal' | 'added' | 'removed'
  leftNum: number | string
  rightNum: number | string
  leftText: string
  rightText: string
}

const diffLines = computed<DiffLine[]>(() => {
  const left = leftContent.value.split('\n')
  const right = rightContent.value.split('\n')
  const result: DiffLine[] = []

  // Simple LCS-based diff
  const lcs = computeLCS(left, right)
  let li = 0
  let ri = 0
  let lNum = 1
  let rNum = 1

  for (const line of lcs) {
    // Lines removed from left
    while (li < left.length && left[li] !== line) {
      result.push({
        type: 'removed',
        leftNum: lNum++,
        rightNum: '',
        leftText: left[li],
        rightText: '',
      })
      li++
    }
    // Lines added in right
    while (ri < right.length && right[ri] !== line) {
      result.push({
        type: 'added',
        leftNum: '',
        rightNum: rNum++,
        leftText: '',
        rightText: right[ri],
      })
      ri++
    }
    // Common line
    result.push({
      type: 'equal',
      leftNum: lNum++,
      rightNum: rNum++,
      leftText: line,
      rightText: line,
    })
    li++
    ri++
  }
  // Remaining lines
  while (li < left.length) {
    result.push({
      type: 'removed',
      leftNum: lNum++,
      rightNum: '',
      leftText: left[li++],
      rightText: '',
    })
  }
  while (ri < right.length) {
    result.push({
      type: 'added',
      leftNum: '',
      rightNum: rNum++,
      leftText: '',
      rightText: right[ri++],
    })
  }

  return result
})

function computeLCS(a: string[], b: string[]): string[] {
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0))

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1])
    }
  }

  const result: string[] = []
  let i = m
  let j = n
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      result.unshift(a[i - 1])
      i--
      j--
    } else if (dp[i - 1][j] > dp[i][j - 1]) {
      i--
    } else {
      j--
    }
  }
  return result
}
</script>

<style scoped>
.plan-diff {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  margin: 12px 0;
  overflow: hidden;
}

.plan-diff-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  font-weight: 500;
  font-size: 14px;
}

.version-select {
  display: flex;
  align-items: center;
  gap: 8px;
}

.vs-text {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.plan-diff-content {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 1px;
  background: var(--el-border-color-lighter);
}

.diff-panel {
  background: var(--el-fill-color-blank);
  padding: 12px;
}

.diff-label {
  font-size: 12px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
  margin-bottom: 8px;
}

.diff-lines {
  max-height: 300px;
  overflow-y: auto;
  font-family: monospace;
  font-size: 12px;
  line-height: 1.6;
}

.diff-line {
  display: flex;
  gap: 8px;
  padding: 1px 4px;
  border-radius: 2px;
}

.diff-line.added {
  background: #dcfce7;
  color: #166534;
}

.diff-line.removed {
  background: #fee2e2;
  color: #991b1b;
}

.diff-line.equal {
  background: transparent;
}

.line-num {
  width: 30px;
  text-align: right;
  color: var(--el-text-color-placeholder);
  user-select: none;
  flex-shrink: 0;
}

.line-content {
  flex: 1;
  white-space: pre-wrap;
  word-break: break-word;
}

.final-plan {
  border-top: 1px solid var(--el-border-color-lighter);
  padding: 12px;
  background: var(--el-fill-color-lighter);
}

.final-plan-header {
  font-size: 13px;
  font-weight: 500;
  margin-bottom: 8px;
  color: var(--el-color-success);
}

.final-plan-content {
  font-size: 13px;
  line-height: 1.6;
  white-space: pre-wrap;
  margin-bottom: 8px;
}

.plan-adopted,
.plan-rejected {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
}

.label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
</style>
