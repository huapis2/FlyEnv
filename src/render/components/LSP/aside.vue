<template>
  <li
    v-if="showItem"
    class="non-draggable"
    :class="{ active: currentPage === '/lsp' }"
    @click="nav"
  >
    <div class="left">
      <div class="icon-block">
        <yb-icon :svg="import('@/svg/lsp.svg?raw')" width="30" height="30" />
      </div>
      <span class="title">LSP</span>
    </div>
  </li>
</template>
<script lang="ts" setup>
  import { AsideSetup } from '@/core/ASide'
  const { showItem, currentPage, nav } = AsideSetup('lsp')
</script>
