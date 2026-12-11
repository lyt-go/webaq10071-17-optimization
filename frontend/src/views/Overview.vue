<template>
  <section class="page">
    <header class="page-head">
      <div>
        <h2>运营概览</h2>
        <p class="page-desc">汇总各业务模块的关键指标，先看总量再看异常。</p>
      </div>
      <div class="page-actions">
        <button class="btn" type="button" @click="refresh">重新统计</button>
        <button class="btn primary" type="button" data-testid="start-json-export" @click="downloadJson">导出JSON</button>
        <button class="btn" type="button" @click="downloadCsv">导出CSV</button>
      </div>
    </header>
    <div class="stat-row">
      <article v-for="card in cards" :key="card.label" class="stat-card">
        <span class="stat-label">{{ card.label }}</span>
        <strong class="stat-value">{{ card.value }}</strong>
      </article>
    </div>
    <table class="data-table">
      <thead>
        <tr><th>业务模块</th><th>记录总数</th><th>待处理</th><th>异常量</th><th>健康度</th></tr>
      </thead>
      <tbody>
        <tr v-for="row in moduleRows" :key="row.name">
          <td>{{ row.name }}</td>
          <td>{{ row.created }}</td>
          <td>{{ row.pending }}</td>
          <td>{{ row.abnormal }}</td>
          <td>
            <span :class="healthClass(row)">{{ healthLabel(row) }}</span>
          </td>
        </tr>
      </tbody>
    </table>
    <h3 style="margin-top:24px;">跨模块页面聚合</h3>
    <table class="data-table" v-if="pageAggregations.length > 0">
      <thead>
        <tr>
          <th>页面路径</th>
          <th>加载序列</th>
          <th>TTFB均值</th>
          <th>FCP均值</th>
          <th>LCP均值</th>
          <th>TTI均值</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="agg in pageAggregations" :key="agg.pagePath">
          <td>{{ agg.pagePath }}</td>
          <td>{{ agg.timelineCount }}</td>
          <td>{{ agg.ttfbAvg }}ms</td>
          <td>{{ agg.fcpAvg }}ms</td>
          <td>{{ agg.lcpAvg }}ms</td>
          <td>{{ agg.ttiAvg }}ms</td>
        </tr>
      </tbody>
    </table>
    <footer class="page-foot">
      <span>数据保存在本机浏览器里，换浏览器或清缓存会回到示例数据</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'

import {
  loadOverview,
  aggregateByPagePath,
  type PageLoadAggregation,
  downloadCrossModuleCsv,
} from '@/api/local-service'
import { beginFullExport } from '@/api/export-store'
import type { OverviewResult } from '@/data/types'

const cards = ref<OverviewResult['cards']>([])
const moduleRows = ref<OverviewResult['modules']>([])
const pageAggregations = ref<PageLoadAggregation[]>([])

function refresh() {
  const payload = loadOverview()
  cards.value = payload.cards
  moduleRows.value = payload.modules
  try {
    pageAggregations.value = aggregateByPagePath()
  } catch {
    pageAggregations.value = []
  }
}

function healthClass(row: { pending: number; abnormal: number }): string {
  if (row.abnormal > 0) return 'fail-tag'
  if (row.pending > 2) return 'warn-tag'
  return 'pass-tag'
}

function healthLabel(row: { pending: number; abnormal: number }): string {
  if (row.abnormal > 0) return '异常'
  if (row.pending > 2) return '待处理'
  return '正常'
}

function downloadJson() {
  // 只发起导出并生成回执；报告准备完成后由回执面板领取，避免一次性
  // 序列化卡住主线程。
  beginFullExport()
}

function downloadCsv() {
  try { downloadCrossModuleCsv() } catch { /* noop */ }
}

onMounted(refresh)
</script>