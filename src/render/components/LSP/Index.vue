<template>
  <section class="soft-index-panel main-right-panel lsp-panel">
    <header class="panel-heading">
      <div>
        <h2>{{ t('lsp.title') }}</h2>
        <p>{{ t('lsp.intro') }}</p>
      </div>
    </header>
    <div class="toolbar">
      <el-radio-group
        v-model="filter"
        class="panel-segments"
        :aria-label="t('common.label.status')"
      >
        <el-radio-button v-for="key in filters" :key="key" :value="key">
          {{ t(`lsp.${key}`) }} · {{ counts[key] }}
        </el-radio-button>
      </el-radio-group>
      <el-input v-model="query" clearable :prefix-icon="Search" :placeholder="t('lsp.search')" />
      <el-button
        circle
        :icon="Refresh"
        :loading="controller.loading"
        :title="t('common.action.refresh')"
        :aria-label="t('common.action.refresh')"
        @click="controller.refresh({ reloadPath: true })"
      />
    </div>
    <el-alert v-if="controller.error" type="error" :closable="false" :title="controller.error" />
    <div v-loading="controller.loading && !controller.items.length" class="server-list">
      <article v-for="row in rows" :key="row.id" :data-server="row.id">
        <div class="summary">
          <div class="identity">
            <strong>{{ row.name }}</strong>
            <span class="status" :class="row.status"
              >{{ t(`lsp.${row.status}`) }} {{ row.version }}</span
            >
            <p
              >{{ row.language
              }}<span v-if="row.source === 'sdk'"> · {{ t('lsp.toolchain') }}</span>
              <span v-else-if="row.requires.length">
                · {{ t('lsp.requires', { tools: row.requires.join(' / ') }) }}</span
              ></p
            >
          </div>
          <div v-if="controller.operations[row.id]?.active" class="running" role="status">
            <el-icon class="is-loading"><Loading /></el-icon>
            {{ stage(row.id) }}
            <span v-if="controller.operations[row.id].percent != null"
              >{{ controller.operations[row.id].percent }}%</span
            >
          </div>
          <div v-else-if="row.source !== 'sdk' && row.status !== 'unknown'" class="actions">
            <el-button
              v-if="row.status === 'missing'"
              type="primary"
              plain
              :disabled="unavailable(row)"
              @click="controller.change('install', row)"
              >{{ t('base.install') }}</el-button
            >
            <template v-else>
              <el-button
                type="primary"
                plain
                :disabled="unavailable(row)"
                @click="controller.change('update', row)"
                >{{ t(row.status === 'broken' ? 'lsp.repair' : 'lsp.update') }}</el-button
              >
              <el-button type="danger" plain @click="uninstall(row)">{{
                t('common.action.uninstall')
              }}</el-button>
            </template>
          </div>
        </div>
        <p v-if="tips[row.id]">{{ t(tips[row.id]) }}</p>
        <p v-if="row.unsupported" class="warning">{{ t('lsp.unsupported') }}</p>
        <p v-else-if="row.missing.length" class="warning">{{
          t(row.source === 'sdk' ? 'lsp.needToolchain' : 'lsp.need', {
            tools: row.missing.join(', ')
          })
        }}</p>
        <p v-if="row.problem" class="error">{{ row.problem }}</p>
        <p v-if="controller.operations[row.id]?.error" class="error" role="alert">
          {{
            controller.operations[row.id].unknown
              ? t('lsp.uncertain')
              : controller.operations[row.id].error
          }}
        </p>
        <details v-if="row.commands.length">
          <summary>{{ t('lsp.details') }}</summary>
          <div v-for="entry in row.commands" :key="entry.path" class="command">
            <code>{{ entry.path }} {{ entry.args.join(' ') }}</code>
            <el-button link type="primary" @click="copy(entry.path)">{{
              t('lsp.copyPath')
            }}</el-button>
            <el-button link type="primary" @click="copy(command(entry))">{{
              t('lsp.copyCommand')
            }}</el-button>
          </div>
        </details>
        <details v-if="controller.operations[row.id]?.stages.length">
          <summary>{{ t('lsp.log') }}</summary>
          <p>{{
            controller.operations[row.id].stages.map((s) => t(`lsp.stages.${s}`)).join(' → ')
          }}</p>
        </details>
      </article>
      <el-empty v-if="!rows.length && !controller.loading && !controller.error" />
    </div>
  </section>
</template>

<script lang="ts" setup>
  import { computed, h, onMounted, ref } from 'vue'
  import { Loading, Refresh, Search } from '@element-plus/icons-vue'
  import { ElMessage, ElMessageBox } from 'element-plus'
  import { clipboard } from '@/util/NodeFn'
  import { I18nT as t } from '@lang/index'
  import type { LspItem } from '@fork/module/LSP/Catalog'
  import controller from './Controller'

  const filters = ['all', 'installed', 'missing'] as const
  const filter = ref<(typeof filters)[number]>('all')
  const query = ref('')
  const tips: Record<string, string> = {
    'vscode-langservers-extracted': 'lsp.bundle',
    'vue-language-server': 'lsp.vue',
    jdtls: 'lsp.java',
    'ruby-lsp': 'lsp.ruby',
    'csharp-ls': 'lsp.csharp',
    fsautocomplete: 'lsp.fsharp'
  }
  const normalize = (text: string) =>
    text
      .normalize('NFKC')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .replace(/ ?\/ ?/g, '/')
  const matching = computed(() => {
    const search = normalize(query.value)
    if (!search) return controller.items
    const languages = search.split('/').filter(Boolean)
    if (!languages.length) return []
    const terms = search.split(' ')
    const exact: LspItem[] = []
    const partial: LspItem[] = []
    for (const row of controller.items) {
      const language = normalize(row.language)
      const aliases = language.split('/')
      const fields = [language, normalize(row.name), normalize(row.id)]
      if (fields.includes(search) || aliases.includes(search)) {
        exact.push(row)
      } else if (
        (languages.length > 1 && languages.every((name) => aliases.includes(name))) ||
        terms.every((term) => fields.some((field) => field.includes(term)))
      ) {
        partial.push(row)
      }
    }
    return [...exact, ...partial]
  })
  const groups = computed(() => ({
    all: matching.value,
    installed: matching.value.filter((row) => !!row.version || row.status === 'detected'),
    missing: matching.value.filter((row) => row.status === 'missing')
  }))
  const rows = computed(() => groups.value[filter.value])
  const counts = computed(() => ({
    all: groups.value.all.length,
    installed: groups.value.installed.length,
    missing: groups.value.missing.length
  }))
  const unavailable = (row: LspItem) => row.unsupported || !!row.missing.length
  const stage = (id: string) => {
    const current = controller.operations[id].stages.at(-1)
    return current ? t(`lsp.stages.${current}`) : t('common.label.status')
  }
  const uninstall = async (row: LspItem) => {
    const content = h('div', [
      h('p', t('lsp.confirm', { name: row.name, version: row.version })),
      h('code', { style: 'overflow-wrap:anywhere;user-select:text' }, row.directory),
      ...(row.commands.length > 1 || row.id === 'vscode-langservers-extracted'
        ? [h('p', t('lsp.bundle'))]
        : [])
    ])
    try {
      await ElMessageBox.confirm(content, t('common.action.uninstall'), {
        type: 'warning',
        confirmButtonText: t('common.action.uninstall'),
        cancelButtonText: t('base.cancel')
      })
    } catch {
      return
    }
    await controller.change('uninstall', row)
  }
  const command = (entry: LspItem['commands'][number]) => {
    const bin = entry.path.includes('\\')
      ? `"${entry.path}"`
      : `'${entry.path.replaceAll("'", "'\\''")}'`
    return [bin, ...entry.args].join(' ')
  }
  const copy = async (text: string) => {
    try {
      await clipboard.writeText(text)
      ElMessage.success(t('base.copySuccess'))
    } catch {
      ElMessage.error(t('lsp.copyFailed'))
    }
  }
  onMounted(() => {
    if (!controller.loading) void controller.refresh()
  })
</script>

<style scoped lang="scss">
  .lsp-panel {
    min-width: 0;
    gap: 18px;
    p {
      font-size: 13px;
      line-height: 1.6;
      color: var(--el-text-color-secondary);
      overflow-wrap: anywhere;
    }
    .toolbar,
    .summary,
    .command,
    .running {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .toolbar {
      flex-wrap: wrap;
    }
    .el-input {
      flex: 1;
      min-width: 180px;
    }
    .server-list {
      flex: 1;
      overflow: auto;
      min-height: 160px;
      margin-bottom: 16px;
      border: 1px solid var(--el-border-color-lighter);
      border-radius: 14px;
      box-shadow: var(--flyenv-surface-shadow);
      background: var(--el-bg-color);
    }
    article {
      padding: 15px 20px;
      content-visibility: auto;
      contain-intrinsic-block-size: auto 83px;
    }
    article + article {
      border-top: 1px solid var(--el-border-color-lighter);
    }
    .summary {
      justify-content: space-between;
      flex-wrap: wrap;
    }
    .identity {
      flex: 1;
      min-width: 180px;
    }
    strong {
      font-weight: 600;
      color: var(--el-text-color-primary);
    }
    .status {
      display: inline-block;
      font-size: 12px;
      border-radius: 100px;
      padding: 1px 8px;
      background: var(--el-fill-color-light);
      margin-left: 10px;
      color: var(--el-text-color-secondary);
    }
    .status::before {
      content: '';
      display: inline-block;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
      vertical-align: 2px;
      margin-right: 5px;
    }
    .installed,
    .detected {
      color: color-mix(in srgb, var(--el-color-success) 60%, var(--el-text-color-primary));
      background: color-mix(in srgb, var(--el-color-success) 12%, transparent);
    }
    .broken,
    .unknown,
    .warning {
      color: var(--el-color-warning);
    }
    .error {
      color: var(--el-color-danger);
      user-select: text;
    }
    summary,
    .running {
      color: var(--el-color-primary);
      font-size: 13px;
    }
    summary {
      cursor: pointer;
      width: fit-content;
      list-style: revert;
    }
    .command {
      flex-wrap: wrap;
      padding: 6px 0;
    }
    code {
      font-family: var(--app-code-font, monospace);
      font-size: 12px;
      flex: 1;
      min-width: 160px;
      overflow-wrap: anywhere;
      user-select: text;
    }
  }
</style>
