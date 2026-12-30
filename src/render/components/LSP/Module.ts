import { defineAsyncComponent } from 'vue'
import type { AppModuleItem } from '@/core/type'
import { I18nT } from '@lang/index'

const module: AppModuleItem = {
  moduleType: 'language',
  typeFlag: 'lsp',
  label: () => I18nT('lsp.title'),
  icon: import('@/svg/lsp.svg?raw'),
  asideIndex: 21,
  index: defineAsyncComponent(() => import('./Index.vue')),
  aside: defineAsyncComponent(() => import('./aside.vue')),
  isService: false,
  isTray: false
}
export default module
