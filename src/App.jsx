import { useCallback, useEffect, useState } from 'react';
import AmbientBackground from './components/AmbientBackground.jsx';
import EthicsModal from './components/EthicsModal.jsx';
import Header from './components/Header.jsx';
import SplashOverlay from './components/SplashOverlay.jsx';
import Toast from './components/Toast.jsx';
import { AppProvider, useApp } from './context/AppContext.jsx';
import { primeGlyphRuntime } from './engines/brushEngine.js';
import { installGlobalErrorGuards } from './engines/resilienceEngine.js';
import S1PaperPage from './pages/S1PaperPage.jsx';
import S2SamplePage from './pages/S2SamplePage.jsx';
import S3ArchivePage from './pages/S3ArchivePage.jsx';
import S4CanvasPage from './pages/S4CanvasPage.jsx';

const STAGE_PAGES = {
  S1: S1PaperPage,
  S2: S2SamplePage,
  S3: S3ArchivePage,
  S4: S4CanvasPage
};

function Workspace() {
  const {
    activeStage,
    splashOpen,
    splashKey,
    closeSplash,
    ethicsOpen,
    ethicsAcked,
    setEthicsOpen
  } = useApp();
  const [workspaceReveal, setWorkspaceReveal] = useState(false);
  const revealWorkspace = useCallback(() => setWorkspaceReveal(true), []);

  useEffect(() => {
    primeGlyphRuntime();
    const uninstall = installGlobalErrorGuards();
    return () => uninstall();
  }, []);

  useEffect(() => {
    if (splashOpen) setWorkspaceReveal(false);
  }, [splashOpen]);

  /* 首次启动：开屏结束后若未确认伦理声明，稍作停顿再弹出 */
  useEffect(() => {
    if (splashOpen || ethicsAcked) return undefined;
    const timer = window.setTimeout(() => setEthicsOpen(true), 420);
    return () => window.clearTimeout(timer);
  }, [splashOpen, ethicsAcked, setEthicsOpen]);

  /* 开屏期间锁定页面滚动 */
  useEffect(() => {
    document.body.style.overflow = splashOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  }, [splashOpen]);

  const StagePage = STAGE_PAGES[activeStage] || S4CanvasPage;

  return (
    <div className="relative min-h-screen">
      <AmbientBackground />
      <Header />
      <main
        className={`relative z-10 mx-auto max-w-[1600px] px-5 pb-5 pt-4 ${
          workspaceReveal ? 'workspace-reveal' : ''
        }`}
      >
        <div key={activeStage} className="page-enter">
          <StagePage />
        </div>
      </main>
      {ethicsOpen ? <EthicsModal /> : null}
      <Toast />
      {splashOpen ? (
        <SplashOverlay
          key={splashKey}
          onClose={closeSplash}
          onLeaving={revealWorkspace}
        />
      ) : null}
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <Workspace />
    </AppProvider>
  );
}
