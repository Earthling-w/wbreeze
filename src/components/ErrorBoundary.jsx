import { Component } from 'react';

/** v1.20 根级错误边界：极端异常也保持米白玻璃界面，绝不白屏。 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { failed: false, detail: '' };
    this.handleReset = this.handleReset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { failed: true, detail: String(error?.message || error || '未知异常') };
  }

  componentDidCatch(error, info) {
    if (typeof console !== 'undefined' && console.error) {
      console.error('[WBreeze] 根级异常已捕获', error, info?.componentStack || '');
    }
  }

  handleReset() {
    this.setState({ failed: false, detail: '' });
    if (typeof window !== 'undefined') {
      window.setTimeout(() => window.location.reload(), 40);
    }
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="flex min-h-screen items-center justify-center px-6">
        <div className="w-full max-w-[440px] rounded-2xl border border-[rgba(31,29,26,0.10)] bg-[rgba(244,241,234,0.88)] p-7 text-center shadow-[0_20px_60px_rgba(31,29,26,0.10)] backdrop-blur">
          <div className="mx-auto mb-4 flex h-9 w-9 items-center justify-center rounded-full border border-[rgba(184,59,50,0.28)]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#B83B32]" />
          </div>
          <p className="text-[13px] font-medium tracking-[0.04em] text-[#1F1D1A]">
            工作台遇到极端异常
          </p>
          <p className="mt-2 text-[11px] leading-relaxed text-[#7A746B]">
            你的本地真迹与档案不会被上传或丢失。点击下方按钮即可安全恢复工作台。
          </p>
          <p className="mt-2 break-all font-mono text-[9.5px] tabular-nums text-[#7A746B]/70">
            {this.state.detail}
          </p>
          <button
            type="button"
            onClick={this.handleReset}
            className="focus-ring mt-5 rounded-full border border-[rgba(31,29,26,0.14)] px-4 py-1.5 text-[11px] text-[#1F1D1A] transition-colors hover:border-[rgba(31,29,26,0.28)]"
          >
            一键恢复工作台
          </button>
        </div>
      </div>
    );
  }
}
