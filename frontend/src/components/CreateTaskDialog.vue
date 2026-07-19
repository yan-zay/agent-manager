<template>
  <el-dialog v-model="visible" title="新建任务" width="600px">
    <el-form :model="form" label-width="100px">
      <el-form-item label="任务名称" required>
        <el-input v-model="form.name" placeholder="输入任务名称" />
      </el-form-item>
      <el-form-item label="需求" required>
        <el-input
          v-model="form.requirement"
          type="textarea"
          placeholder="描述你的需求..."
          :rows="4"
        />
      </el-form-item>

      <el-divider content-position="left">工作区</el-divider>
      <el-form-item label="选择项目">
        <el-select
          v-model="form.projectPath"
          placeholder="选择项目"
          style="width: 100%"
          filterable
          remote
          :remote-method="searchProjects"
          :loading="loadingProjects"
          @change="handleProjectChange"
        >
          <el-option
            v-for="project in filteredProjects"
            :key="project.path"
            :label="project.name"
            :value="project.path"
          >
            <div class="project-option">
              <span class="project-name">{{ project.name }}</span>
              <el-tag v-if="project.isGitRepo" type="success" size="small">Git</el-tag>
              <span v-if="project.currentBranch" class="project-branch">{{
                project.currentBranch
              }}</span>
            </div>
          </el-option>
        </el-select>
      </el-form-item>

      <el-form-item v-if="isGitRepo" label="分支">
        <el-select
          v-model="form.branch"
          placeholder="选择分支"
          style="width: 100%"
          filterable
          allow-create
        >
          <el-option-group v-if="branches.current" label="当前分支">
            <el-option :label="branches.current" :value="branches.current">
              <span>{{ branches.current }}</span>
              <el-tag type="success" size="small" style="margin-left: 8px">当前</el-tag>
            </el-option>
          </el-option-group>
          <el-option-group v-if="branches.local.length > 0" label="本地分支">
            <el-option v-for="b in branches.local" :key="b" :label="b" :value="b" />
          </el-option-group>
        </el-select>
      </el-form-item>

      <el-divider content-position="left">选项</el-divider>
      <el-form-item label="自动执行">
        <el-checkbox
          v-model="form.autoExecute"
          :disabled="!isGitRepo"
          title="自动执行需要先选择 Git 项目"
        >
          生成方案后直接执行
        </el-checkbox>
      </el-form-item>
      <el-form-item label="Ultracode">
        <el-checkbox v-model="form.ultracode">开启深度推理模式</el-checkbox>
      </el-form-item>
      <el-form-item label="Workflow">
        <el-checkbox v-model="form.workflow">开启多步骤自动化</el-checkbox>
      </el-form-item>
    </el-form>
    <template #footer>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" :loading="loading" @click="handleCreate">创建</el-button>
    </template>
  </el-dialog>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useTaskApi } from '../composables/useTaskApi.js'
import type { CreateTaskRequest } from '../types/task.js'

const { getBranches } = useTaskApi()

interface Props {
  modelValue: boolean
  loading?: boolean
  projects: Array<{ name: string; path: string; isGitRepo: boolean; currentBranch?: string }>
  loadingProjects?: boolean
}

const props = defineProps<Props>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  create: [data: CreateTaskRequest]
}>()

const visible = computed({
  get: () => props.modelValue,
  set: value => emit('update:modelValue', value),
})

const form = ref({
  name: '',
  requirement: '',
  autoExecute: false,
  ultracode: false,
  workflow: false,
  projectPath: '',
  branch: 'main',
})

const filteredProjects = ref(props.projects)
const branches = ref<{ current: string; local: string[]; remote: string[] }>({
  current: '',
  local: [],
  remote: [],
})

const isGitRepo = computed(() => {
  if (!form.value.projectPath) return false
  const project = props.projects.find(p => p.path === form.value.projectPath)
  return project?.isGitRepo || false
})

watch(
  () => props.projects,
  newProjects => {
    filteredProjects.value = newProjects
  }
)

watch(isGitRepo, enabled => {
  if (!enabled) form.value.autoExecute = false
})

function searchProjects(query: string) {
  if (query) {
    filteredProjects.value = props.projects.filter(
      project =>
        project.name.toLowerCase().includes(query.toLowerCase()) ||
        project.path.toLowerCase().includes(query.toLowerCase())
    )
  } else {
    filteredProjects.value = props.projects
  }
}

async function handleProjectChange(projectPath: string) {
  const project = props.projects.find(p => p.path === projectPath)
  if (project?.isGitRepo) {
    await loadBranches(projectPath)
  } else {
    branches.value = { current: '', local: [], remote: [] }
  }
}

async function loadBranches(projectPath: string) {
  try {
    branches.value = await getBranches(projectPath)
    if (branches.value.current) {
      form.value.branch = branches.value.current
    }
  } catch (err) {
    console.error('Failed to load branches:', err)
    ElMessage.error('加载分支列表失败，请检查网络连接')
  }
}

function handleCreate() {
  if (!form.value.name || !form.value.requirement) {
    ElMessage.warning('请填写任务名称和需求')
    return
  }
  const project = props.projects.find(p => p.path === form.value.projectPath)
  emit('create', {
    name: form.value.name,
    requirement: form.value.requirement,
    autoExecute: form.value.autoExecute,
    ultracode: form.value.ultracode,
    workflow: form.value.workflow,
    projectName: project?.name || undefined,
    projectPath: form.value.projectPath || undefined,
    branch: form.value.branch || undefined,
  })
  // 重置表单
  form.value = {
    name: '',
    requirement: '',
    autoExecute: false,
    ultracode: false,
    workflow: false,
    projectPath: '',
    branch: 'main',
  }
}
</script>

<style scoped>
.project-option {
  display: flex;
  align-items: center;
  gap: 8px;
}

.project-name {
  flex: 1;
}

.project-branch {
  font-size: 12px;
  color: #909399;
}
</style>
