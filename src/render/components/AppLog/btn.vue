<template>
  <el-button class="mr-2" link @click.stop="showLog()">
    <yb-icon :svg="import('@/svg/log1.svg?raw')" width="17" height="17" />
  </el-button>
</template>
<script lang="ts" setup>
  import { showLog } from './Panel'
</script>
