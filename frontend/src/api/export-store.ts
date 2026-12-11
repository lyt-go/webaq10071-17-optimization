import { readonly, ref } from 'vue'

import {
  cancelExportReceipt,
  claimExportReceipt,
  downloadJsonText,
  getExportReceipt,
  listExportReceipts,
  reconcileExportReceipts,
  startFullExportJob,
  type ExportJob,
  type ExportReceiptWithModules,
} from './full-export'

// 导出回执在应用内共享：任意页面发起导出，侧边栏和概览页都能看到同一份状态。
const receipts = ref<ExportReceiptWithModules[]>([])
const preparing = ref(false)
const message = ref('')

let activeJob: ExportJob | null = null

function sync(): void {
  receipts.value = listExportReceipts()
}

export function refreshExportReceipts(): void {
  sync()
}

export function initExportReceipts(): void {
  reconcileExportReceipts()
  sync()
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (event) => {
      if (event.key && event.key !== 'load-timeline:export-receipts') return
      sync()
    })
  }
}

export function beginFullExport(): ExportJob {
  sync()
  const job = startFullExportJob()
  activeJob = job
  preparing.value = true
  message.value = '正在准备完整报告…'
  sync()

  void job.promise.then((receipt) => {
    // 只让最近一次任务改写「准备中」标记，旧任务的收尾不影响新任务。
    if (activeJob === job) preparing.value = false
    const latest = getExportReceipt(receipt.id)
    if (latest && latest.status === '可领取') {
      message.value = `完整报告已可领取：${latest.totalEntries} 条记录，${latest.moduleDetails.length} 个模块`
    } else if (latest && latest.status === '已取消') {
      message.value = latest.cancelReason ?? '导出已取消'
    }
    sync()
  })

  return job
}

export function cancelReceipt(id: string): void {
  if (cancelExportReceipt(id)) {
    if (id === activeJob?.receipt.id) preparing.value = false
    message.value = '已取消，未生成可导出文件'
    sync()
  }
}

/** 领取或重新打开回执：下载的文件始终是回执对应的那一份完整报告。 */
export async function claimAndDownload(id: string): Promise<boolean> {
  message.value = '正在读取报告…'
  const claimed = await claimExportReceipt(id)
  if (!claimed) {
    message.value = '该回执没有可导出的完整文件'
    sync()
    return false
  }
  // 让出一次主线程，避免大文件下载与界面更新挤在同一帧里。
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  downloadJsonText(claimed.fileName, claimed.content)
  message.value = claimed.firstClaim
    ? `已领取 ${claimed.fileName}`
    : `已重新下载 ${claimed.fileName}`
  sync()
  return true
}

export const exportReceipts = readonly(receipts)
export const exportPreparing = readonly(preparing)
export const exportMessage = readonly(message)
