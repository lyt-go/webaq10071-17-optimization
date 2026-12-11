import { MODULE_BY_KEY } from '@/data/modules'
import { allRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'

/**
 * 完整 JSON 导出任务。
 *
 * 关键点：
 * 1. 点击导出的瞬间对本地数据做一次「整体快照」，后续登记（本标签或其它标签）
 *    不会掺进这次报告，因此报告要么整份包含新增记录，要么整份不含。
 * 2. 序列化按小块进行，每块之间把主线程让给浏览器，避免一次 JSON.stringify
 *    把输入响应卡住。
 * 3. 报告先生成为「回执」，完成后进入「可领取」；领取时才真正下载。
 *    回执内容和领取时的文件一一对应，事后重新打开仍是同一份文件。
 */

export type ExportReceiptStatus = '准备中' | '可领取' | '已领取' | '已取消'

export interface ExportReceipt {
  id: string
  receiptNo: string
  /** 创建该回执的标签页标识，用于区分「本标签刷新」和「其它标签仍在准备」。 */
  owner: string
  createdAt: string
  updatedAt: string
  exportedAt: string
  status: ExportReceiptStatus
  totalEntries: number
  moduleTotals: Record<string, number>
  fileName: string
  size: number
  claimedAt?: string
  cancelledAt?: string
  cancelReason?: string
}

export interface ExportReceiptWithModules extends ExportReceipt {
  moduleDetails: { key: string; name: string; total: number }[]
}

export interface ExportJob {
  receipt: ExportReceipt
  /** 准备完成（可领取）或被取消后 resolve。 */
  promise: Promise<ExportReceipt>
  cancel: () => void
}

const RECEIPTS_KEY = 'load-timeline:export-receipts'
const TAB_OWNER_KEY = 'load-timeline:tab-owner'
const DB_NAME = 'load-timeline-exports'
const DB_VERSION = 1
const CHUNK_STORE = 'report-chunks'
/** 持久化分块大小（字符数），避免一次性塞给 IndexedDB。 */
const STORAGE_CHUNK_SIZE = 48 * 1024
/** 每批序列化最多占用主线程的时间预算（毫秒）。 */
const SLICE_BUDGET_MS = 3
/** 「准备中」回执超过这个时长仍未完成，就视为已中断。 */
const STALE_PREPARING_MS = 2 * 60 * 1000
/** 最多保留的完整报告份数（含最近一份已领取报告）。 */
const MAX_RETAINED_REPORTS = 6
/** 跨标签取消抽检间隔（毫秒）；过密会让主线程反复读 localStorage。 */
const CANCEL_CHECK_INTERVAL_MS = 100

const memoryContent = new Map<string, string[]>()
const cancelledJobs = new Set<string>()

function nowIso(): string {
  return new Date().toISOString()
}

function tabOwner(): string {
  try {
    const existing = window.sessionStorage.getItem(TAB_OWNER_KEY)
    if (existing) return existing
    const created = `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
    window.sessionStorage.setItem(TAB_OWNER_KEY, created)
    return created
  } catch {
    return 'tab-unknown'
  }
}

function makeReceiptId(): string {
  return `RPT-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`
}

/**
 * 让出主线程。用 MessageChannel 排到下一个宏任务，保证浏览器有机会处理输入、
 * 定时器和绘制；只靠微任务或 rAF 仍可能把一帧占满。
 */
function yieldToMain(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel === 'function') {
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        channel.port1.close()
        resolve()
      }
      channel.port2.postMessage(null)
    } else {
      setTimeout(resolve, 0)
    }
  })
}

function readReceiptList(): ExportReceipt[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  try {
    const raw = window.localStorage.getItem(RECEIPTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as ExportReceipt[]) : []
  } catch {
    return []
  }
}

function writeReceiptList(list: ExportReceipt[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  try {
    window.localStorage.setItem(RECEIPTS_KEY, JSON.stringify(list.slice(0, 30)))
  } catch {
    /* 存储受限时仍保留内存中的回执 */
  }
}

function persistReceipt(receipt: ExportReceipt): void {
  const list = readReceiptList().filter((item) => item.id !== receipt.id)
  list.unshift({ ...receipt })
  writeReceiptList(list)
}

/** 只列出回执，不触发任何数据读取。 */
export function listExportReceipts(): ExportReceiptWithModules[] {
  return readReceiptList().map((receipt) => ({
    ...receipt,
    moduleDetails: Object.keys(receipt.moduleTotals ?? {}).map((key) => ({
      key,
      name: MODULE_BY_KEY.get(key)?.name ?? key,
      total: receipt.moduleTotals[key] ?? 0,
    })),
  }))
}

export function getExportReceipt(id: string): ExportReceiptWithModules | undefined {
  return listExportReceipts().find((receipt) => receipt.id === id)
}

/** 页面重新载入时，把本标签遗留下来的「准备中」回执收尾掉，避免出现半份文件。 */
export function reconcileExportReceipts(): ExportReceiptWithModules[] {
  const owner = tabOwner()
  const list = readReceiptList()
  const now = Date.now()
  let changed = false
  for (const receipt of list) {
    if (receipt.status !== '准备中') continue
    const stale = now - Date.parse(receipt.updatedAt || receipt.createdAt) > STALE_PREPARING_MS
    // 本标签重新加载后不可能再有任务在跑；其它标签的「准备中」只有在明显过期时
    // 才收尾，避免误伤仍在生成中的报告。
    if (receipt.owner === owner || stale) {
      receipt.status = '已取消'
      receipt.cancelledAt = nowIso()
      receipt.updatedAt = receipt.cancelledAt
      receipt.cancelReason = receipt.owner === owner
        ? '页面已重新载入，未生成完整文件'
        : '长时间未完成，已自动取消'
      changed = true
      void deleteReportContent(receipt.id)
    }
  }
  if (changed) writeReceiptList(list)
  return listExportReceipts()
}

// ========== IndexedDB 分块存储 ==========

interface ChunkRecord {
  reportId: string
  seq: number
  text: string
}

let dbPromise: Promise<IDBDatabase | null> | null = null

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null)
      return
    }
    let settled = false
    const finish = (db: IDBDatabase | null) => {
      if (settled) return
      settled = true
      resolve(db)
    }
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(CHUNK_STORE)) {
          const store = db.createObjectStore(CHUNK_STORE, { keyPath: ['reportId', 'seq'] })
          store.createIndex('reportId', 'reportId', { unique: false })
        }
      }
      request.onsuccess = () => finish(request.result)
      request.onerror = () => finish(null)
      request.onblocked = () => finish(null)
    } catch {
      finish(null)
    }
  })
  return dbPromise
}

async function writeChunk(db: IDBDatabase, record: ChunkRecord): Promise<void> {
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CHUNK_STORE, 'readwrite')
      tx.objectStore(CHUNK_STORE).put(record)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

async function saveReportContent(id: string, content: string): Promise<void> {
  const chunks: string[] = []
  for (let offset = 0; offset < content.length; offset += STORAGE_CHUNK_SIZE) {
    chunks.push(content.slice(offset, offset + STORAGE_CHUNK_SIZE))
  }
  if (chunks.length === 0) chunks.push('')
  memoryContent.set(id, chunks)

  const db = await openDb()
  if (!db) return
  for (let seq = 0; seq < chunks.length; seq++) {
    await writeChunk(db, { reportId: id, seq, text: chunks[seq] })
    await yieldToMain()
  }
}

async function readReportContent(id: string): Promise<string | null> {
  const cached = memoryContent.get(id)
  if (cached) return cached.join('')

  const db = await openDb()
  if (!db) return null
  const records = await new Promise<ChunkRecord[]>((resolve) => {
    try {
      const tx = db.transaction(CHUNK_STORE, 'readonly')
      const index = tx.objectStore(CHUNK_STORE).index('reportId')
      const request = index.getAll(id)
      request.onsuccess = () => resolve((request.result ?? []) as ChunkRecord[])
      request.onerror = () => resolve([])
    } catch {
      resolve([])
    }
  })
  if (records.length === 0) return null
  records.sort((a, b) => a.seq - b.seq)
  const chunks = records.map((record) => record.text)
  memoryContent.set(id, chunks)
  return chunks.join('')
}

async function deleteReportContent(id: string): Promise<void> {
  memoryContent.delete(id)
  const db = await openDb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(CHUNK_STORE, 'readwrite')
      const store = tx.objectStore(CHUNK_STORE)
      const index = store.index('reportId')
      const request = index.openKeyCursor(IDBKeyRange.only(id))
      request.onsuccess = () => {
        const cursor = request.result
        if (cursor) {
          store.delete(cursor.primaryKey)
          cursor.continue()
        }
      }
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
      tx.onabort = () => resolve()
    } catch {
      resolve()
    }
  })
}

/**
 * 清理最旧回执的分块内容，给新报告腾出空间。保留最近几份有内容的报告，
 * 并始终保留最新一份已领取的完整报告，方便从原领取入口重新核对。
 */
function pruneOldContents(keepId: string): void {
  const list = readReceiptList()
  const withContent = list.filter(
    (receipt) => receipt.id !== keepId && (receipt.status === '可领取' || receipt.status === '已领取'),
  )
  const newestClaimed = withContent.find((receipt) => receipt.status === '已领取')
  for (const receipt of withContent.slice(MAX_RETAINED_REPORTS)) {
    if (receipt.id === newestClaimed?.id) continue
    void deleteReportContent(receipt.id)
  }
}

// ========== 分块序列化 ==========

function indentLines(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces)
  return text
    .split('\n')
    .map((line) => pad + line)
    .join('\n')
}

/**
 * 按模块、按行分块生成与 JSON.stringify(data, null, 2) 完全一致的文本。
 * 每处理一小批就让出主线程。
 */
async function buildFullJson(
  snapshot: Record<string, EntryRow[]>,
  exportedAt: string,
  isCancelled: () => boolean,
): Promise<string> {
  const parts: string[] = []
  const keys = Object.keys(snapshot)

  parts.push('{\n')
  parts.push('  "exportVersion": 1,\n')
  parts.push(`  "exportedAt": ${JSON.stringify(exportedAt)},\n`)
  parts.push('  "repo": "load-timeline",\n')
  parts.push('  "modules": {')

  for (let keyIndex = 0; keyIndex < keys.length; keyIndex++) {
    if (isCancelled()) throw new ExportCancelledError()
    const key = keys[keyIndex]
    const rows = snapshot[key] ?? []
    if (keyIndex > 0) parts.push(',')
    parts.push('\n')
    parts.push(`    ${JSON.stringify(key)}: `)
    if (rows.length === 0) {
      parts.push('[]')
      await yieldToMain()
      continue
    }
    parts.push('[')

    let sliceStart = performance.now()
    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      if (isCancelled()) throw new ExportCancelledError()
      if (rowIndex > 0) parts.push(',')
      parts.push('\n')
      parts.push(indentLines(JSON.stringify(rows[rowIndex], null, 2), 6))
      if (performance.now() - sliceStart >= SLICE_BUDGET_MS) {
        await yieldToMain()
        if (isCancelled()) throw new ExportCancelledError()
        sliceStart = performance.now()
      }
    }
    parts.push('\n    ]')
  }

  parts.push('\n  },\n')
  parts.push('  "meta": [')

  const meta = [...MODULE_BY_KEY.values()].map((module) => ({
    key: module.key,
    name: module.name,
    entity: module.entity,
  }))
  let metaSliceStart = performance.now()
  for (let index = 0; index < meta.length; index++) {
    if (isCancelled()) throw new ExportCancelledError()
    if (index > 0) parts.push(',')
    parts.push('\n')
    parts.push(indentLines(JSON.stringify(meta[index], null, 2), 4))
    if (performance.now() - metaSliceStart >= SLICE_BUDGET_MS) {
      await yieldToMain()
      if (isCancelled()) throw new ExportCancelledError()
      metaSliceStart = performance.now()
    }
  }
  parts.push('\n  ]\n}')

  // 大字符串合并本身也控制在一次小块里；先让出一次主线程再合并。
  await yieldToMain()
  if (isCancelled()) throw new ExportCancelledError()
  return parts.join('')
}

export class ExportCancelledError extends Error {
  constructor() {
    super('导出已取消')
    this.name = 'ExportCancelledError'
  }
}

// ========== 导出任务 ==========

function buildReceipt(snapshot: Record<string, EntryRow[]>): ExportReceipt {
  const createdAt = nowIso()
  const moduleTotals: Record<string, number> = {}
  let totalEntries = 0
  for (const [key, rows] of Object.entries(snapshot)) {
    moduleTotals[key] = rows.length
    totalEntries += rows.length
  }
  const id = makeReceiptId()
  return {
    id,
    receiptNo: id,
    owner: tabOwner(),
    createdAt,
    updatedAt: createdAt,
    exportedAt: createdAt,
    status: '准备中',
    totalEntries,
    moduleTotals,
    fileName: `full-export-load-timeline-${Date.now()}.json`,
    size: 0,
  }
}

export function startFullExportJob(): ExportJob {
  // 快照只取一次：此后任何登记都会写入新的数组/对象，不会改动这里。
  const snapshot = allRows()
  const receipt = buildReceipt(snapshot)
  // 回执先落盘，面板立刻能看到「准备中」，也才能随时取消。
  persistReceipt(receipt)
  pruneOldContents(receipt.id)
  // 跨标签取消检查会读 localStorage；不要每行都读，按时间间隔抽检即可。
  let lastCancelCheck = 0
  const isCancelled = () => {
    if (cancelledJobs.has(receipt.id)) return true
    const now = performance.now()
    if (now - lastCancelCheck < CANCEL_CHECK_INTERVAL_MS) return false
    lastCancelCheck = now
    const current = readReceiptList().find((item) => item.id === receipt.id)
    if (current && current.status === '已取消') {
      cancelledJobs.add(receipt.id)
      return true
    }
    return false
  }
  /** 收尾前强制再确认一次，避免抽检间隔错过其它标签的取消。 */
  const isCancelledNow = () => {
    if (cancelledJobs.has(receipt.id)) return true
    lastCancelCheck = 0
    return isCancelled()
  }

  const promise = (async (): Promise<ExportReceipt> => {
    try {
      await yieldToMain()
      if (isCancelled()) return receipt

      const content = await buildFullJson(snapshot, receipt.exportedAt, isCancelled)
      if (isCancelled()) return receipt

      // 大致估算字节数，避免为了一个展示用的大小再整份扫一遍内容。
      receipt.size = content.length * 2
      await saveReportContent(receipt.id, content)
      // 即将标成可领取前强制确认一次，避免把已被取消的报告重新放出来。
      if (isCancelledNow()) {
        await deleteReportContent(receipt.id)
        return receipt
      }

      receipt.status = '可领取'
      receipt.updatedAt = nowIso()
      persistReceipt(receipt)
      return receipt
    } catch (error) {
      if (error instanceof ExportCancelledError) {
        return receipt
      }
      receipt.status = '已取消'
      receipt.cancelledAt = nowIso()
      receipt.updatedAt = receipt.cancelledAt
      receipt.cancelReason = error instanceof Error ? error.message : String(error)
      persistReceipt(receipt)
      await deleteReportContent(receipt.id)
      return receipt
    } finally {
      cancelledJobs.delete(receipt.id)
    }
  })()

  return {
    receipt,
    promise,
    cancel: () => {
      const receiptNow = getExportReceipt(receipt.id) ?? receipt
      if (receiptNow.status === '已领取') return
      cancelledJobs.add(receipt.id)
      receipt.status = '已取消'
      receipt.cancelledAt = nowIso()
      receipt.updatedAt = receipt.cancelledAt
      receipt.cancelReason = '已取消，未生成可导出文件'
      persistReceipt(receipt)
      void deleteReportContent(receipt.id)
    },
  }
}

/**
 * 领取回执：返回该回执对应的完整文件。已领取的回执再次打开也返回同一份内容。
 * 尚未完成或已取消的回执返回 null（没有半份文件）。
 */
export async function claimExportReceipt(
  id: string,
): Promise<{
  receipt: ExportReceiptWithModules
  fileName: string
  content: string
  /** 本次是否是第一次领取（false 表示重新打开已领取的报告）。 */
  firstClaim: boolean
} | null> {
  const receipt = getExportReceipt(id)
  if (!receipt) return null
  if (receipt.status !== '可领取' && receipt.status !== '已领取') return null

  const content = await readReportContent(id)
  if (content === null) return null

  const firstClaim = receipt.status === '可领取'
  if (firstClaim) {
    const raw = readReceiptList().find((item) => item.id === id)
    if (raw) {
      raw.status = '已领取'
      raw.claimedAt = nowIso()
      raw.updatedAt = raw.claimedAt
      persistReceipt(raw)
    }
  }
  return { receipt: getExportReceipt(id) ?? receipt, fileName: receipt.fileName, content, firstClaim }
}

/** 取消一个尚未领取的回执；已领取的回执不能取消。 */
export function cancelExportReceipt(id: string): boolean {
  const raw = readReceiptList().find((item) => item.id === id)
  if (!raw) return false
  if (raw.status === '已领取' || raw.status === '已取消') return false
  cancelledJobs.add(id)
  raw.status = '已取消'
  raw.cancelledAt = nowIso()
  raw.updatedAt = raw.cancelledAt
  raw.cancelReason = '已取消，未生成可导出文件'
  persistReceipt(raw)
  void deleteReportContent(id)
  return true
}

// ========== 下载 ==========

export function downloadJsonText(fileName: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = fileName
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}
