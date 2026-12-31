<template>
  <div class="soft-index-panel main-right-panel startup-group-page">
    <header class="panel-heading">
      <div>
        <h2>{{ I18nT('common.startupGroup.title') }}</h2>
        <p>{{ I18nT('common.startupGroup.description') }}</p>
      </div>
      <el-tooltip
        v-if="isAddLocked"
        placement="left"
        :content="I18nT('common.startupGroup.licenseTips')"
      >
        <el-button :icon="Lock" @click="toLicense">
          {{ I18nT('common.startupGroup.add') }}
        </el-button>
      </el-tooltip>
      <el-button v-else-if="groups.length" :icon="Plus" type="primary" @click="openEditor()">
        {{ I18nT('common.startupGroup.add') }}
      </el-button>
    </header>

    <div class="main-block">
      <el-scrollbar>
        <div v-if="!groups.length && store.loaded" class="empty-groups">
          <svg width="124" height="112" viewBox="0 0 124 112" fill="none" aria-hidden="true">
            <g stroke="currentColor" stroke-linejoin="round" stroke-width="2">
              <path d="M15 70 62 94 109 70" stroke-opacity=".34" />
              <path d="M15 57 62 81 109 57" stroke-opacity=".6" />
              <path d="m15 44 47-24 47 24-47 24Z" fill="currentColor" fill-opacity=".1" />
              <path d="M62 32v12m-8-8a12 8 0 1 0 16 0" stroke-linecap="round" stroke-width="3" />
            </g>
          </svg>
          <p>{{ I18nT('common.startupGroup.noGroups') }}</p>
          <el-button type="primary" :icon="Plus" @click="openEditor()">
            {{ I18nT('common.startupGroup.add') }}
          </el-button>
        </div>

        <draggable
          v-else-if="groups.length"
          v-model="orderedGroups"
          item-key="id"
          handle=".startup-group-card-drag-handle"
          class="group-grid"
          ghost-class="startup-group-card-ghost"
          :disabled="reordering || groups.length < 2"
          @end="persistGroupOrder"
        >
          <template #item="{ element: group }">
            <GroupCard
              :group="group"
              :is-default="store.defaultStartupGroupId === group.id"
              :reorder-enabled="groups.length > 1"
              @group-change="executeGroup"
              @member-change="executeMember"
              @edit="openEditor"
              @delete="removeGroup"
              @default-change="defaultChange"
            />
          </template>
        </draggable>
      </el-scrollbar>
    </div>

    <GroupEditor v-model="editorVisible" :group="editingGroup" @saved="refreshAfterMutation" />
  </div>
</template>

<script lang="ts" setup>
  import { Lock, Plus } from '@element-plus/icons-vue'
  import { ElMessageBox } from 'element-plus'
  import { computed, onMounted, ref, watch } from 'vue'
  import draggable from 'vuedraggable'

  import { I18nT } from '@lang/index'
  import { SetupStore } from '@/components/Setup/store'
  import Router from '@/router'
  import { AppStore } from '@/store/app'
  import { MessageError, MessageSuccess } from '@/util/Element'
  import GroupCard from './GroupCard.vue'
  import GroupEditor from './GroupEditor.vue'
  import { StartupGroup } from './class/StartupGroup'
  import { StartupGroupManager } from './class/StartupGroupManager'
  import type { StartupGroupItem, StartupGroupRunResult } from './type'

  const store = StartupGroupManager.store
  store.init().catch()
  const groups = computed(() => store.groups)
  const orderedGroups = ref<StartupGroup[]>([])
  const appStore = AppStore()
  const setupStore = SetupStore()
  const isAddLocked = computed(() => store.isCreationLocked(setupStore.isActive))
  const editorVisible = ref(false)
  const editingGroup = ref<StartupGroup>()
  const reordering = ref(false)
  const itemLabel = (item: StartupGroupItem) =>
    StartupGroupManager.getMemberDisplayTitle(item, I18nT('common.startupGroup.noRemark'))

  const toLicense = () => {
    setupStore.tab = 'licenses'
    appStore.currentPage = '/setup'
    Router.push({ path: '/setup' }).then().catch()
  }

  const openEditor = (group?: StartupGroup) => {
    if (!group && isAddLocked.value) {
      toLicense()
      return
    }
    editingGroup.value = group
    editorVisible.value = true
  }

  const resultMessage = (result: StartupGroupRunResult) => {
    const lines = result.members.map((member) => {
      const error = member.error ? `: ${member.error}` : ''
      return `${itemLabel(member.item)} — ${I18nT(`common.startupGroup.outcome.${member.outcome}`)}${error}`
    })
    return lines.join('<br/>') || I18nT('base.success')
  }

  const execute = async (operation: () => Promise<StartupGroupRunResult | undefined>) => {
    try {
      const result = await operation()
      if (!result) return
      const hasError = result.members.some((item) => ['failed', 'invalid'].includes(item.outcome))
      if (hasError) MessageError(resultMessage(result))
      else MessageSuccess(resultMessage(result))
    } catch (error) {
      MessageError(error instanceof Error ? error.message : `${error}`)
    }
  }

  const executeGroup = (group: StartupGroup, enabled: boolean) =>
    execute(() => StartupGroupManager.setGroupEnabled(group, enabled))

  const executeMember = (group: StartupGroup, item: StartupGroupItem, enabled: boolean) =>
    execute(() => StartupGroupManager.setMemberEnabled(group, item, enabled))

  const ensureSources = () =>
    StartupGroupManager.ensureSources(groups.value).catch((error) => {
      MessageError(error instanceof Error ? error.message : `${error}`)
    })

  const removeGroup = async (group: StartupGroup) => {
    try {
      await ElMessageBox.confirm(
        I18nT('common.startupGroup.deleteConfirm', { name: group.name }),
        I18nT('host.warning'),
        { type: 'warning' }
      )
      await store.remove(group.id)
      await ensureSources()
    } catch {}
  }

  const defaultChange = async (group: StartupGroup, enabled: boolean) => {
    const saved = await store.setDefault(enabled ? group.id : undefined)
    if (!saved) MessageError(I18nT('common.startupGroup.defaultEmptyDisabled'))
  }

  const refreshAfterMutation = async () => {
    editingGroup.value = undefined
    await ensureSources()
  }

  const persistGroupOrder = async () => {
    if (reordering.value) return
    reordering.value = true
    try {
      await store.reorder(orderedGroups.value.map((group) => group.id))
      orderedGroups.value = [...groups.value]
    } catch (error) {
      orderedGroups.value = [...groups.value]
      MessageError(error instanceof Error ? error.message : `${error}`)
    } finally {
      reordering.value = false
    }
  }

  watch(
    () => [...groups.value],
    () => {
      if (!reordering.value) orderedGroups.value = [...groups.value]
    },
    { immediate: true }
  )

  watch(
    () => groups.value.map((group) => `${group.id}:${group.updatedAt}`).join('|'),
    ensureSources
  )
  onMounted(ensureSources)
</script>

<style scoped lang="scss">
  .group-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 350px), 1fr));
    gap: 18px;
    padding: 2px 2px 12px;
  }

  .empty-groups {
    display: flex;
    min-height: clamp(280px, 66vh, 620px);
    flex-direction: column;
    align-items: center;
    justify-content: center;
    text-align: center;
    color: var(--el-color-primary);

    p {
      max-width: 34em;
      color: var(--el-text-color-secondary);
      margin: 4px 0 22px;
    }
  }

  :deep(.startup-group-card-ghost) {
    opacity: 0.35;
  }
</style>
