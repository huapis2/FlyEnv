<template>
  <div class="soft-index-panel main-right-panel">
    <div class="mt-3 shrink-0 max-[960px]:pl-5">
      <div role="tablist" class="panel-segments inline-flex flex-wrap">
        <button
          v-for="item in tabs"
          :key="item.value"
          type="button"
          role="tab"
          :aria-selected="store.tab === item.value"
          class="h-7 cursor-pointer rounded-md border-0 bg-transparent px-3 py-1 text-xs"
          @click="store.tab = item.value"
          >{{ item.label }}</button
        >
      </div>
    </div>
    <div class="main-block">
      <Common v-if="store.tab === 'base'"></Common>
      <ModuleVM v-else-if="store.tab === 'module'" />
      <Plugins v-else-if="store.tab === 'plugins'" />
      <LazyPanel v-else-if="store.tab === 'editor'" :loader="loadUIConfig" />
      <Licenses v-else-if="store.tab === 'licenses'" />
      <About v-else-if="store.tab === 'about'" />
    </div>
  </div>
</template>

<script lang="ts" setup>
  import { computed } from 'vue'
  import LazyPanel from '@/components/LazyPanel.vue'
  import Common from './Common.vue'
  import { I18nT } from '@lang/index'
  import { SetupStore } from '@/components/Setup/store'
  import Licenses from './Licenses/index.vue'
  import About from './About/index.vue'
  import ModuleVM from './Module/index.vue'
  import Plugins from './Plugins/index.vue'

  const loadUIConfig = () => import('./UIConfig/index.vue')
  const store = SetupStore()

  const tabs = computed(() => {
    return [
      {
        value: 'base',
        label: I18nT('base.setupBase')
      },
      {
        value: 'module',
        label: I18nT('setup.moduleTitle')
      },
      {
        value: 'editor',
        label: 'UI'
      },
      {
        value: 'licenses',
        label: I18nT('setup.Licenses')
      },
      {
        value: 'about',
        label: I18nT('base.about')
      },
      {
        value: 'plugins',
        label: I18nT('setup.pluginsTitle')
      }
    ]
  })
</script>
