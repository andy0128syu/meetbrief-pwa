import { Component, type ReactNode } from 'react'

export function FullPageNotice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="full-page-notice" role="alert">
      <h1>{title}</h1>
      {children}
    </div>
  )
}

export class ErrorBoundary extends Component<{ children: ReactNode }, { message: string | null }> {
  state = { message: null }

  static getDerivedStateFromError(err: unknown) {
    return { message: err instanceof Error ? err.message : String(err) }
  }

  render() {
    if (this.state.message === null) return this.props.children
    return (
      <FullPageNotice title="畫面發生錯誤">
        <p>已儲存的會議與錄音仍在這台裝置上，請勿清除瀏覽器資料。重新載入通常就能恢復。</p>
        <p className="full-page-notice-detail">{this.state.message}</p>
        <button type="button" className="btn btn-primary" onClick={() => location.reload()}>重新載入</button>
      </FullPageNotice>
    )
  }
}
