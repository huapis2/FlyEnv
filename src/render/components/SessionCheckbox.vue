<template>
  <span class="inline-flex" @click.stop>
    <el-checkbox
      :model-value="modelValue"
      :indeterminate="indeterminate"
      @change="emit('change', $event === true)"
    />
  </span>
</template>

<script lang="ts" setup>
  defineProps<{ modelValue: boolean; indeterminate?: boolean }>()
  const emit = defineEmits<{ change: [selected: boolean] }>()
</script>
