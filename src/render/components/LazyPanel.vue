<template>
  <component :is="panel" v-if="panel" />
  <div v-else-if="failed" role="alert" class="flex items-center justify-center gap-3 p-6">
    {{ I18nT('base.fail') }}
    <el-button @click="load">{{ I18nT('common.action.refresh') }}</el-button>
  </div>
  <div v-else role="status" class="p-6 text-center">{{ I18nT('base.loading') }}</div>
</template>

<script lang="ts" setup>
  import { ref, shallowRef, type Component } from 'vue'
  import { I18nT } from '@lang/index'

  const props = defineProps<{ loader: () => Promise<{ default: Component }> }>()
  const panel = shallowRef<Component>()
  const failed = ref(false)
  let loading = false

  async function load() {
    if (loading || panel.value) return
    loading = true
    failed.value = false
    try {
      panel.value = (await props.loader()).default
    } catch {
      failed.value = true
    } finally {
      loading = false
    }
  }

  void load()
</script>
