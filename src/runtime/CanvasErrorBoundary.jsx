import { Component } from 'react'
import { getCanvasRecovery, getCanvasRuntime, requestCanvasSave } from './canvasRuntime.js'

export default class CanvasErrorBoundary extends Component {
  state = { failed: false, message: '', backupDownloaded: false }

  static getDerivedStateFromError() { return { failed: true } }

  retry = async () => {
    if (getCanvasRuntime().dirty && !this.state.backupDownloaded && await requestCanvasSave() !== true) {
      this.setState({ message: '尚有未保存修改。请先下载临时备份，再重新打开画布。' })
      return
    }
    this.setState({ failed: false, message: '' })
  }

  backup = () => {
    try {
      const snapshot = getCanvasRecovery() || window.__cowartEditor?.store.getStoreSnapshot()
      if (!snapshot) throw new Error('当前没有可导出的临时快照，已有作品仍保存在项目 canvas 文件夹。')
      const blob = new Blob([JSON.stringify(snapshot)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `canvas-recovery-${Date.now()}.json`
      link.click()
      this.setState({ backupDownloaded: true, message: '临时备份已下载。可重试显示；如有缺失，请把备份文件发给 Codex 恢复。' })
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) { this.setState({ message: error.message }) }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return <main className="cowart-status" role="alert"><div className="canvas-recovery"><h1>画布显示遇到了问题</h1><p>项目里的已保存作品仍然保留。可以重试显示，或先下载临时备份。</p><div className="canvas-recovery-actions"><button onClick={this.retry}>重试显示</button><button onClick={this.backup}>下载临时备份</button></div>{this.state.message && <p>{this.state.message}</p>}</div></main>
  }
}
