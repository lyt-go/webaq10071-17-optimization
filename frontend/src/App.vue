<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">加载时序图</h1>
      <nav class="nav-list">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          {{ item.label }}
        </RouterLink>
      </nav>
      <div class="side-footer">
        <ExportReceipts />
        <button class="btn-side ghost" type="button" data-testid="sidebar-export" @click="downloadFullReport">完整导出JSON</button>
        <button class="btn-side ghost" type="button" @click="downloadCrossModule">跨模块CSV</button>
        <button class="btn-side ghost" type="button" @click="resetAll">重置全部数据</button>
      </div>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">登记页面加载时序剖面，记录首次加载至交互就绪的完整资源序列。</span>
        <span class="head-meta">{{ metaInfo }}</span>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { downloadCrossModuleCsv, batchResetAll, generateCrossModuleReport } from '@/api/local-service'
import { beginFullExport, initExportReceipts } from '@/api/export-store'
import ExportReceipts from '@/components/ExportReceipts.vue'

const reportSummary = ref('')

const metaInfo = computed(() => reportSummary.value)

onMounted(() => {
  initExportReceipts()
  try {
    const report = generateCrossModuleReport()
    reportSummary.value = `共${report.totalModules}个模块，${report.totalEntries}条记录`
  } catch {
    reportSummary.value = ''
  }
})

function downloadFullReport() {
  beginFullExport()
}

function downloadCrossModule() {
  try {
    downloadCrossModuleCsv()
  } catch { /* noop */ }
}

function resetAll() {
  if (confirm('确定要重置全部模块数据为初始示例吗？当前修改将丢失！')) {
    batchResetAll()
    location.reload()
  }
}

const navItems = [
  { label: "运营概览", path: "/" },
  { label: "加载序列", path: "/timeline" },
  { label: "DNS解析", path: "/dns" },
  { label: "TCP连接", path: "/tcp" },
  { label: "TLS握手", path: "/ssl" },
  { label: "首字节时间", path: "/ttfb" },
  { label: "首次绘制", path: "/fcp" },
  { label: "最大绘制", path: "/lcp" },
  { label: "首次输入", path: "/fid" },
  { label: "交互就绪", path: "/tti" },
  { label: "慢资源", path: "/slow" },
  { label: "加载优先级", path: "/priority" },
  { label: "阻塞清单", path: "/block" },
  { label: "渲染阶段", path: "/render" },
  { label: "内存回收", path: "/gc" },
  { label: "事件处理", path: "/event" },
  { label: "聚合分析", path: "/summary" },
  { label: "阈值监控", path: "/threshold" },
  { label: "导出报告", path: "/export" },
]
</script>