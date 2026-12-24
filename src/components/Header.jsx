import { useState } from 'react';
import WBreezeIcon from './WBreezeIcon.jsx';
import DiagnosticsDrawer from './DiagnosticsDrawer.jsx';
import { useApp } from '../context/AppContext.jsx';

/**
 * 顶部导航：52px 极简单行
 * 左品牌 / 中纯文字阶段切换 / 右文字微按钮
 */
export default function Header() {
  const { stages, activeStage, setActiveStage, replaySplash, openEthics } = useApp();
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);

  return (
    <header className="sticky top-0 z-40 h-[52px] shrink-0 border-b border-[rgba(31,29,26,0.07)] bg-[rgba(248,246,240,0.82)] [backdrop-filter:blur(16px)] [-webkit-backdrop-filter:blur(16px)]">
      <div className="mx-auto flex h-full max-w-[1600px] items-center justify-between px-6">
        <div className="flex shrink-0 items-center gap-2">
          <WBreezeIcon size={26} />
          <span className="font-display text-[16px] tracking-[0.1em] text-ink">写清风</span>
        </div>

        <nav aria-label="阶段切换" className="flex h-full items-center gap-8">
          {stages.map((stage) => {
            const active = stage.id === activeStage;
            return (
              <button
                key={stage.id}
                type="button"
                onClick={() => setActiveStage(stage.id)}
                aria-pressed={active}
                className={`focus-ring relative flex h-full items-center text-[12.5px] tracking-[0.04em] transition-colors ${
                  active ? 'font-semibold text-ink' : 'font-normal text-ink-soft hover:text-ink'
                }`}
              >
                {stage.label}
                {active ? (
                  <span className="absolute bottom-[11px] left-1/2 h-[2px] w-4 -translate-x-1/2 rounded-full bg-ink" />
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={replaySplash}
            className="focus-ring rounded-full px-2.5 py-1 text-[12px] text-ink-soft transition-colors hover:bg-white/70 hover:text-ink"
          >
            开屏
          </button>
          <button
            type="button"
            onClick={openEthics}
            className="focus-ring rounded-full px-2.5 py-1 text-[12px] text-ink-soft transition-colors hover:bg-white/70 hover:text-ink"
          >
            合规
          </button>
          <button
            type="button"
            onClick={() => setDiagnosticsOpen(true)}
            className="focus-ring rounded-full px-2.5 py-1 text-[12px] text-ink-soft transition-colors hover:bg-white/70 hover:text-ink"
          >
            监控
          </button>
        </div>
      </div>
      <DiagnosticsDrawer
        open={diagnosticsOpen}
        onClose={() => setDiagnosticsOpen(false)}
      />
    </header>
  );
}
