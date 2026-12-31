<template>
  <el-card class="startup-group-card" shadow="never">
    <template #header>
      <div class="flex items-center gap-3">
        <yb-icon
          v-if="reorderEnabled"
          class="startup-group-card-drag-handle h-5 w-5 shrink-0 cursor-grab active:cursor-grabbing"
          :svg="import('@/svg/handle.svg?raw')"
        />
        <span
          class="group-icon"
          :style="{ '--group-color': group.color || 'var(--el-color-primary)' }"
        >
          <svg width="25" height="25" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="m3 8 9-4.5L21 8l-9 4.5L3 8Zm0 4 9 4.5 9-4.5M3 16l9 4.5 9-4.5"
              stroke="currentColor"
              stroke-width="1.65"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </span>
        <div class="min-w-0 flex-1">
          <h3 class="truncate" :title="group.name">{{ group.name }}</h3>
          <p v-if="group.description" class="truncate" :title="group.description">
            {{ group.description }}
          </p>
        </div>
        <el-switch
          :aria-label="group.name"
          :model-value="groupRunning"
          :disabled="groupDisabled"
          :before-change="groupBeforeChange"
        />
      </div>
    </template>

    <el-scrollbar v-if="group.items.length" max-height="260px">
      <div v-for="({ item, title, path }, index) in members" :key="item.id" class="group-member">
        <span class="member-order" aria-hidden="true">{{ index + 1 }}</span>
        <div class="min-w-0 flex-1">
          <div class="truncate text-sm font-medium" :title="title">
            {{ title }}
          </div>
          <p class="truncate" :title="path">{{ path }}</p>
        </div>
        <el-switch
          size="small"
          :aria-label="title"
          :model-value="memberRunning(item)"
          :disabled="StartupGroupManager.isMemberDisabled(group, item)"
          :before-change="() => memberBeforeChange(item)"
        />
      </div>
    </el-scrollbar>
    <p v-else class="py-6 text-center">{{ I18nT('common.startupGroup.emptyMembers') }}</p>

    <template #footer>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <el-tooltip
          :content="I18nT('common.startupGroup.defaultTooltip')"
          placement="top"
          :show-after="600"
        >
          <el-checkbox :model-value="isDefault" :disabled="defaultDisabled" @change="defaultChange">
            {{ I18nT('common.startupGroup.default') }}
          </el-checkbox>
        </el-tooltip>
        <div class="card-actions">
          <el-tooltip :content="I18nT('common.action.edit')" placement="top">
            <el-button
              :icon="Edit"
              circle
              :aria-label="I18nT('common.action.edit')"
              @click="emit('edit', group)"
            />
          </el-tooltip>
          <el-tooltip :content="I18nT('common.action.delete')" placement="top">
            <el-button
              :icon="Delete"
              :aria-label="I18nT('common.action.delete')"
              circle
              class="delete"
              @click="emit('delete', group)"
            />
          </el-tooltip>
        </div>
      </div>
    </template>
  </el-card>
</template>

<script lang="ts" setup>
  import { Delete, Edit } from '@element-plus/icons-vue'
  import { computed } from 'vue'

  import { I18nT } from '@lang/index'
  import { StartupGroup } from './class/StartupGroup'
  import { StartupGroupManager } from './class/StartupGroupManager'
  import type { StartupGroupItem } from './type'

  const props = defineProps<{
    group: StartupGroup
    isDefault: boolean
    reorderEnabled?: boolean
  }>()

  const emit = defineEmits<{
    'group-change': [group: StartupGroup, enabled: boolean]
    'member-change': [group: StartupGroup, item: StartupGroupItem, enabled: boolean]
    edit: [group: StartupGroup]
    delete: [group: StartupGroup]
    'default-change': [group: StartupGroup, enabled: boolean]
  }>()

  const groupRunning = computed(() => StartupGroupManager.isGroupRunning(props.group))
  const groupDisabled = computed(
    () =>
      StartupGroupManager.busy ||
      StartupGroupManager.isGroupExecuting(props.group) ||
      props.group.items.length === 0
  )
  const defaultDisabled = computed(() => StartupGroupManager.busy || props.group.items.length === 0)

  const members = computed(() =>
    props.group.items.map((item) => ({
      item,
      title: StartupGroupManager.getMemberDisplayTitle(item, I18nT('common.startupGroup.noRemark')),
      path: StartupGroupManager.getMemberPath(item)
    }))
  )
  const memberRunning = (item: StartupGroupItem) => StartupGroupManager.isMemberRunning(item)
  const groupBeforeChange = () => {
    emit('group-change', props.group, !groupRunning.value)
    return false
  }
  const memberBeforeChange = (item: StartupGroupItem) => {
    emit('member-change', props.group, item, !memberRunning(item))
    return false
  }
  const defaultChange = (value: string | number | boolean) =>
    emit('default-change', props.group, value === true)
</script>

<style scoped lang="scss">
  .startup-group-card {
    display: flex;
    flex-direction: column;
    box-shadow: var(--flyenv-surface-shadow);
    border-color: var(--el-border-color-light);
    border-radius: 16px;

    :deep(.el-card__header) {
      padding: 18px;
    }
    :deep(.el-card__body) {
      flex: 1;
      padding: 0;
    }
    :deep(.el-card__footer) {
      padding: 10px 18px;
      background: var(--el-fill-color-lighter);
    }

    h3 {
      font-size: 16px;
      font-weight: 600;
      line-height: 1.45;
    }
    p,
    .startup-group-card-drag-handle {
      color: var(--el-text-color-secondary);
      font-size: 12px;
    }
  }

  .group-icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 38px;
    height: 38px;
    border-radius: 10px;
    color: white;
    background-color: var(--group-color);
    background-image: linear-gradient(160deg, #ffffff40, #00000014);
    box-shadow: inset 0 0 0 1px #0001;
  }

  .group-member {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 65px;
    margin: 0 18px;

    + .group-member {
      border-top: 1px solid var(--el-border-color-lighter);
    }
  }

  .member-order {
    min-width: 24px;
    padding-inline: 4px;
    line-height: 24px;
    text-align: center;
    font-size: 12px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    color: var(--el-text-color-secondary);
    background: var(--el-fill-color-light);
    border-radius: 7px;
  }

  .card-actions {
    display: flex;
    gap: 4px;
    .el-button {
      margin: 0;
      background: transparent;
      border: none;
      color: var(--el-text-color-secondary);
      &:hover {
        color: var(--el-color-primary);
        background: var(--el-color-primary-light-9);
      }
      &.delete:hover {
        color: var(--el-color-danger);
        background: var(--el-color-danger-light-9);
      }
    }
  }
</style>
