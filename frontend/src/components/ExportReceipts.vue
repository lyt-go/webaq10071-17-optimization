<template>
  <section class="receipt-panel" aria-live="polite" data-testid="export-receipts">
    <header class="receipt-head">
      <h3>完整报告导出</h3>
      <span v-if="exportPreparing" class="receipt-busy">准备中…</span>
    </header>
    <p class="receipt-message" data-testid="export-message">{{ exportMessage }}</p>
    <ul v-if="exportReceipts.length" class="receipt-list">
      <li
        v-for="receipt in exportReceipts"
        :key="receipt.id"
        class="receipt-item"
        :data-testid="`receipt-${receipt.id}`"
        :data-status="receipt.status"
      >
        <div class="receipt-meta">
          <strong class="receipt-no">{{ receipt.receiptNo }}</strong>
          <span class="receipt-status" :class="statusClass(receipt.status)">{{ receipt.status }}</span>
        </div>
        <p class="receipt-sub">
          {{ receipt.totalEntries }} 条 · {{ receipt.moduleDetails.length }} 个模块
        </p>
        <p class="receipt-sub">
          创建 {{ formatTime(receipt.createdAt) }}
          <template v-if="receipt.claimedAt"> · 领取于 {{ formatTime(receipt.claimedAt) }}</template>
        </p>
        <details
          v-if="receipt.status === '可领取' || receipt.status === '已领取'"
          class="receipt-modules"
          @toggle="onToggle(receipt.id, $event)"
        >
          <summary>各模块记录数</summary>
          <ul>
            <li v-for="module in moduleRows(receipt.id, receipt.moduleDetails)" :key="module.key">
              {{ module.name }}：{{ module.total }}
            </li>
          </ul>
        </details>
        <div class="receipt-actions">
          <button
            v-if="receipt.status === '可领取'"
            class="btn primary"
            type="button"
            :data-testid="`claim-${receipt.id}`"
            @click="claim(receipt.id)"
          >
            领取
          </button>
          <button
            v-else-if="receipt.status === '已领取'"
            class="btn"
            type="button"
            :data-testid="`reopen-${receipt.id}`"
            @click="claim(receipt.id)"
          >
            重新打开
          </button>
          <button
            v-if="receipt.status === '准备中' || receipt.status === '可领取'"
            class="btn ghost"
            type="button"
            :data-testid="`cancel-${receipt.id}`"
            @click="onCancel(receipt.id)"
          >
            取消报告
          </button>
          <span v-if="receipt.status === '已取消'" class="receipt-cancelled">未生成可导出文件</span>
        </div>
      </li>
    </ul>
    <p v-else class="receipt-empty">尚未发起完整报告导出。</p>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'

import {
  cancelReceipt,
  claimAndDownload,
  exportMessage,
  exportPreparing,
  exportReceipts,
  refreshExportReceipts,
} from '@/api/export-store'

type ModuleDetail = { key: string; name: string; total: number }

// 模块明细展开后才渲染，避免点击导出时一次性多挂几十个节点。
const expanded = ref(new Set<string>())

function onToggle(id: string, event: Event) {
  const open = (event.target as HTMLDetailsElement).open
  const next = new Set(expanded.value)
  if (open) next.add(id)
  else next.delete(id)
  expanded.value = next
}

function moduleRows(id: string, details: readonly ModuleDetail[]): readonly ModuleDetail[] {
  return expanded.value.has(id) ? details : []
}

/** 领取或重新打开同一回执，始终下载该回执对应的完整报告。 */
async function claim(id: string) {
  await claimAndDownload(id)
}

function onCancel(id: string) {
  cancelReceipt(id)
}

function statusClass(status: string): string {
  if (status === '可领取') return 'pass-tag'
  if (status === '已取消') return 'fail-tag'
  return 'warn-tag'
}

function formatTime(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (isNaN(date.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

refreshExportReceipts()
</script>

<style scoped>
.receipt-panel {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid #2d5a48;
  color: #d5e4db;
  font-size: 12px;
}
.receipt-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.receipt-head h3 {
  margin: 0;
  font-size: 12px;
  color: #eaf3ec;
}
.receipt-busy {
  color: #b5d4c5;
}
.receipt-message {
  margin: 6px 0 8px;
  color: #b5d4c5;
  line-height: 1.5;
}
.receipt-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 46vh;
  overflow-y: auto;
}
.receipt-item {
  border: 1px solid #2d5a48;
  border-radius: 6px;
  padding: 8px;
  background: #12352b;
}
.receipt-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.receipt-no {
  font-family: monospace;
  color: #eaf3ec;
}
.receipt-sub {
  margin: 4px 0;
  color: #b5d4c5;
}
.receipt-modules {
  margin: 4px 0;
}
.receipt-modules summary {
  cursor: pointer;
  color: #b5d4c5;
}
.receipt-modules ul {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  color: #cfe2d6;
}
.receipt-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 6px;
  flex-wrap: wrap;
}
.receipt-actions .btn {
  min-height: 30px;
  padding: 3px 10px;
  font-size: 12px;
}
.receipt-cancelled {
  color: #f2b8b5;
}
.receipt-empty {
  margin: 0;
  color: #b5d4c5;
}
</style>
