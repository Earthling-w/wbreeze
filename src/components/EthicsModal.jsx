import { X } from 'lucide-react';
import { useApp } from '../context/AppContext.jsx';

/**
 * 伦理合规与盲水印声明弹窗。
 * 极简素雅版：单一玻璃面板 + 发丝分隔，不使用嵌套卡片与彩色徽章。
 */
export default function EthicsModal() {
  const { setEthicsOpen, acknowledgeEthics, watermarkId, ethicsAcked } = useApp();
  const close = () => setEthicsOpen(false);

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 sm:p-6">
      <div className="absolute inset-0 bg-[rgba(31,29,26,0.22)] [backdrop-filter:blur(4px)] [-webkit-backdrop-filter:blur(4px)]" aria-hidden="true" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ethics-title"
        className="glass-panel scroll-soft relative max-h-[88vh] w-full max-w-[680px] overflow-y-auto rounded-[20px] p-7 sm:p-8"
      >
        <button
          type="button"
          onClick={close}
          aria-label="关闭声明"
          className="absolute right-4 top-4 grid h-8 w-8 place-items-center rounded-full text-ink-soft transition-colors hover:bg-white/70 hover:text-ink"
        >
          <X size={16} strokeWidth={1.7} />
        </button>

        <p className="eyebrow mb-2">ETHICS · WATERMARK · LOCAL FIRST</p>
        <h2 id="ethics-title" className="pr-10 font-display text-[22px] tracking-[0.04em] text-ink">
          伦理合规与盲水印声明
        </h2>
        <p className="mt-2 text-[12px] text-ink-soft">字迹属于书写者，数据只留在你的设备里。</p>

        <div className="mt-6 space-y-5 text-[12.5px] leading-[1.9] text-ink-soft">
          <section>
            <h3 className="mb-1 text-[12.5px] font-semibold tracking-[0.04em] text-ink">产品定位</h3>
            <p>
              面向个人笔迹数字化传承（留住长辈与亲人的字迹）、无障碍手写辅助（手部不便或康复期人群）以及学习笔记整理三类正当场景。
            </p>
          </section>

          <div className="h-px bg-[rgba(31,29,26,0.06)]" />

          <section>
            <h3 className="mb-1 text-[12.5px] font-semibold tracking-[0.04em] text-ink">合规红线</h3>
            <p>
              全流程纯本地离线运行，样本与字迹不上传云端；<span className="font-semibold text-ink">严禁</span>
              用于票据、合同、借条、证明文件，以及伪造他人签名等任何违法用途。
            </p>
          </section>

          <div className="h-px bg-[rgba(31,29,26,0.06)]" />

          <section>
            <h3 className="mb-1 text-[12.5px] font-semibold tracking-[0.04em] text-ink">技术溯源</h3>
            <p>所有导出图像会自动嵌入不可见数字盲水印，内置一键校验能力，可随时回溯来源与生成设备。</p>
            <div className="mt-2 flex items-center justify-between gap-3 border-b border-[rgba(31,29,26,0.06)] pb-1.5">
              <span className="text-[11px] tracking-[0.08em] text-ink-soft">盲水印标识</span>
              <code className="truncate font-mono text-[11.5px] tracking-[0.06em] text-ink">{watermarkId}</code>
            </div>
          </section>

          <div className="h-px bg-[rgba(31,29,26,0.06)]" />

          <section>
            <h3 className="mb-1 text-[12.5px] font-semibold tracking-[0.04em] text-ink">数据主权</h3>
            <p>无需注册账号、无云端请求、无统计埋点；断网亦可完整使用。关闭页面即结束本次处理。</p>
          </section>
        </div>

        <div className="mt-6 flex flex-col gap-3 border-t border-[rgba(31,29,26,0.06)] pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-[11.5px] leading-relaxed text-ink-soft">
            继续使用即表示你已阅读并承诺：仅在合法、合规、获得授权的个人场景中使用本工具。
          </p>
          <button
            type="button"
            onClick={acknowledgeEthics}
            className="btn-ink shrink-0 px-5 py-2 text-[12.5px] font-medium"
          >
            {ethicsAcked ? '已阅，关闭' : '我已了解并遵守'}
          </button>
        </div>
        <p className="mt-4 text-center font-mono text-[9px] tracking-[0.18em] text-ink-soft/70">
          写清风 · WBreeze v3.9
        </p>
      </div>
    </div>
  );
}
