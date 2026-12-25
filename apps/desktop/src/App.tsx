import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { cx } from "@yume/ui";
import { ApprovalCards } from "./components/ApprovalCards.tsx";
import { AppShotHost } from "./components/AppShot.tsx";
import { CompareView } from "./components/CompareView.tsx";
import { ConnectDialog } from "./components/ConnectDialog.tsx";
import { ConnectScreen } from "./components/ConnectScreen.tsx";
import { ContextMenuHost } from "./components/ContextMenu.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { Moon } from "./components/Moon.tsx";
import { Sidebar, threadsOnScreen } from "./components/Sidebar.tsx";
import { Sky } from "./components/Sky.tsx";
import { Notice } from "./components/Notice.tsx";
import { PairScreen } from "./components/PairScreen.tsx";
import { PhoneShell } from "./components/PhoneShell.tsx";
import { ThreadView } from "./components/ThreadView.tsx";
import { UpdateOverlay } from "./components/Update.tsx";
import { ToolsPanel } from "./components/ToolsPanel.tsx";
import { Welcome } from "./components/Welcome.tsx";
import { modalOpen, PanelClosing } from "./components/Modal.tsx";
import { ShortcutsOverlay } from "./components/ShortcutsOverlay.tsx";
import { useT } from "./i18n/index.ts";
import { inOrder } from "./lib/baku.ts";
import { hasMod } from "./lib/kbd.ts";
import { clampSidebarWidth, readSidebarWidth, saveSidebarWidth, SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN } from "./lib/layout.ts";
import { escapeStopsAgent, FOCUS_COMPOSER_EVENT, isTypingTarget, pickThread } from "./lib/shortcuts.ts";
import { usePhone } from "./lib/phone.ts";
import { usePresence, useLingering } from "./lib/presence.ts";
import { isServedApp } from "./lib/served-app.ts";
import { startUpdateChecks } from "./lib/updater.ts";
import { archiveOnScreen } from "./state/archive.ts";
import { useArtifacts, useArtifactSync } from "./state/artifacts.ts";
import { getBakus, useBakus, useBakuSync } from "./state/bakus.ts";
import { stopComparison } from "./state/compare.ts";
import { attempt, boot, getState, interrupt, openDen, openTool, selectComparison, selectThread, startNewThread, togglePanel, useApp, type Tool } from "./state/store.ts";

const panels = {
  mcp: () => import("./components/McpScreen.tsx"),
  settings: () => import("./components/SettingsScreen.tsx"),
  usage: () => import("./components/usage/UsageScreen.tsx"),
  whatsNew: () => import("./components/WhatsNew.tsx"),
  bakus: () => import("./components/baku/Bakus.tsx"),
  artifacts: () => import("./components/ArtifactsScreen.tsx"),
};

const McpScreen = lazy(() => panels.mcp().then((m) => ({ default: m.McpScreen })));
const SettingsScreen = lazy(() => panels.settings().then((m) => ({ default: m.SettingsScreen })));
const UsageScreen = lazy(() => panels.usage().then((m) => ({ default: m.UsageScreen })));
const WhatsNew = lazy(() => panels.whatsNew().then((m) => ({ default: m.WhatsNew })));
const ArtifactsScreen = lazy(() => panels.artifacts().then((m) => ({ default: m.ArtifactsScreen })));
const Bakus = lazy(() => panels.bakus().then((m) => ({ default: m.Bakus })));
const BakuMaker = lazy(() => panels.bakus().then((m) => ({ default: m.BakuMaker })));

/** Mod+Shift+letter opens a tool (or closes it when already in front). */
const TOOL_KEYS: Record<string, Tool> = { e: "files", b: "browser", g: "git", p: "artifacts" };

/** Whether the Bakus are on screen: all of them, or the room of one. */
const amongBakus = () => {
  const s = getState();
  return s.den || Boolean(s.threads.find((t) => t.id === s.activeThreadId)?.bakuId);
};

/**
 * Thread opened by Mod+1..9 or Alt+Up/Down: the rows of the sidebar as they are on screen, a
 * comparison counting for one, or from one Baku to the next.
 */
function switchThread(move: { step: 1 | -1 } | { index: number }) {
  const s = getState();
  
  if (amongBakus()) {
    const next = pickThread(inOrder(getBakus().bakus ?? []).map((b) => ({ id: b.threadId })), s.activeThreadId, move);
    if (next && next.id !== s.activeThreadId) void selectThread(next.id);
    return;
  }
  
  const rows = threadsOnScreen();
  // A contender without a row of its own stands where its comparison is.
  const comparison = s.comparisons.find((c) => c.threadIds.includes(s.activeThreadId ?? ""));
  const here = s.activeComparisonId ?? (comparison && !rows.some((r) => r.id === s.activeThreadId) ? comparison.id : s.activeThreadId);
  const next = pickThread(rows, here, move);
  
  if (!next || next.id === (s.activeComparisonId ?? s.activeThreadId)) return;
  
  void (next.comparison ? selectComparison(next.id) : selectThread(next.id));
}

export function App() {
  const bootState = useApp((s) => s.boot);
  const activeThreadId = useApp((s) => s.activeThreadId);
  const threads = useApp((s) => s.threads);
  const toolsOpen = useApp((s) => s.panels.tools);
  const mcpOpen = useApp((s) => s.mcpOpen);
  const connectOpen = useApp((s) => s.connectOpen);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const shortcutsRef = useRef(false);
  shortcutsRef.current = shortcutsOpen;
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const theme = useApp((s) => s.theme);
  const screen = useLingering(useApp((s) => s.screen));
  const mcp = usePresence(mcpOpen);
  const thread = threads.find((t) => t.id === activeThreadId);
  const comparison = useApp((s) => s.comparisons.find((c) => c.id === s.activeComparisonId));
  const den = useApp((s) => s.den);
  const covered = useArtifacts((d) => d.full);
  const maker = useLingering(useBakus((d) => d.making));
  
  useBakuSync();
  useArtifactSync();
  
  const phone = usePhone();
  const phoneList = useApp((s) => s.phoneList);

  // The command palette (and anyone else) opens the shortcuts list with this event.
  useEffect(() => {
    const open = () => setShortcutsOpen(true);
    window.addEventListener("yume:shortcuts", open);
    
    return () => window.removeEventListener("yume:shortcuts", open);
  }, []);

  // Strict Mode replays effects. A second connection would close the first during load.
  const started = useRef(false);
  
  useEffect(() => {
    if (started.current) return;
    
    started.current = true;
    
    void boot();
    startUpdateChecks();
  }, []);

  // Panels load once the app is idle, so their first opening animates right away.
  useEffect(() => {
    if (bootState !== "ready") return;
    
    const id = setTimeout(() => Object.values(panels).forEach((load) => void load().catch(() => {})), 800);
    
    return () => clearTimeout(id);
  }, [bootState]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = getState();
      const mod = hasMod(e);
      const key = e.key.toLowerCase();
      const focused = document.activeElement;
      // Anything over the app (Settings, MCP, a dialog) keeps the keyboard: shortcuts wait behind it.
      const blocked = Boolean(s.screen || s.mcpOpen || s.connectOpen || modalOpen());

      const helpKey = (mod && !e.altKey && (e.key === "/" || e.code === "Slash")) || (e.key === "?" && !mod && !e.altKey && !isTypingTarget(focused));
      if (helpKey) {
        if (blocked && !shortcutsRef.current) return;
        e.preventDefault();
        setShortcutsOpen((v) => !v);
        return;
      }
      
      if (blocked || s.boot !== "ready") return;

      const digit = /^Digit([1-9])$/.exec(e.code);
      if (mod && !e.shiftKey && !e.altKey && key === "n") {
        e.preventDefault();
        startNewThread();
      } else if (mod && !e.shiftKey && !e.altKey && key === "l") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(FOCUS_COMPOSER_EVENT));
      } else if (mod && !e.altKey && digit) {
        e.preventDefault();
        switchThread({ index: Number(digit[1]) });
      } else if (e.altKey && !mod && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        // In a field with text, Alt+arrows belong to the text (macOS moves by paragraph).
        if (isTypingTarget(focused) && (focused as HTMLInputElement).value) return;
        e.preventDefault();
        switchThread({ step: e.key === "ArrowUp" ? -1 : 1 });
      } else if (e.ctrlKey && (e.key === "`" || e.code === "Backquote")) {
        e.preventDefault();
        if (s.activeThreadId && !amongBakus()) togglePanel("terminal");
      } else if (mod && e.shiftKey && !e.altKey && key === "a") {
        e.preventDefault();
        if (!e.repeat) archiveOnScreen();
      } else if (mod && e.shiftKey && !e.altKey && TOOL_KEYS[key]) {
        e.preventDefault();
        if (s.activeThreadId && !amongBakus()) openTool(TOOL_KEYS[key]!);
      } else if (mod && e.shiftKey && !e.altKey && key === "d" && s.settings?.bakus) {
        e.preventDefault();
        openDen();
      } else if (e.key === "Escape" && !e.defaultPrevented && escapeStopsAgent(focused, document.body)) {
        // Only from the page or the message box: Escape in any other field is that field's.
        const t = s.threads.find((x) => x.id === s.activeThreadId);
        
        if (t?.status === "running") attempt(interrupt());
        else if (s.activeComparisonId) attempt(stopComparison(s.activeComparisonId));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Other panels can follow the sidebar's width (CSS var on the root).
  useEffect(() => {
    document.documentElement.style.setProperty("--sidebar-width", `${sidebarWidth}px`);
  }, [sidebarWidth]);

  const withBakus = den || Boolean(thread?.bakuId);
  const withTools = Boolean(thread && toolsOpen && !withBakus);
  // On a phone the list takes the whole screen, shaded all over; what is open has the sky to itself.
  const shade = phone ? (phoneList ? window.innerWidth : 0) : sidebarWidth;

  const view = (
    <ErrorBoundary place={activeThreadId ?? comparison?.id ?? String(den)}>
      {withBakus ? (
        <Suspense fallback={null}>
          <Bakus thread={thread} />
        </Suspense>
      ) : thread ? (
        <ThreadView key={thread.id} thread={thread} />
      ) : comparison ? (
        <CompareView key={comparison.id} comparison={comparison} />
      ) : (
        <Welcome />
      )}
    </ErrorBoundary>
  );

  return (
    <div className="relative h-full overflow-hidden">
      <Sky theme={theme} shade={bootState === "ready" ? shade : 0} />
      <div className="relative h-full">
        {bootState === "resolving" ? (
          <div className="grid h-full place-items-center">
            <Moon size={72} floating />
          </div>
        ) : bootState === "no-daemon" ? (
          isServedApp() ? (
            <PairScreen />
          ) : (
            <ConnectScreen />
          )
        ) : phone ? (
          <PhoneShell header={Boolean(thread)}>{view}</PhoneShell>
        ) : (
          <div
            style={{ gridTemplateColumns: withTools ? `${sidebarWidth}px minmax(0,1fr) auto` : `${sidebarWidth}px minmax(0,1fr)` }}
            className="grid h-full"
          >
            <div inert={covered} className="relative h-full min-h-0 min-w-0">
              <Sidebar />
              <SidebarResizer width={sidebarWidth} onChange={setSidebarWidth} />
            </div>
            <main inert={covered} className="min-h-0 py-3 pr-3">
              {view}
            </main>
            {withTools && thread && <ToolsPanel thread={thread} />}
          </div>
        )}
      </div>
      {mcp.mounted && bootState === "ready" && (
        <PanelClosing.Provider value={mcp.closing}>
          <Suspense fallback={null}>
            <McpScreen />
          </Suspense>
        </PanelClosing.Provider>
      )}
      {maker.value && bootState === "ready" && (
        <PanelClosing.Provider value={maker.closing}>
          <Suspense fallback={null}>
            <BakuMaker from={maker.value} />
          </Suspense>
        </PanelClosing.Provider>
      )}
      {connectOpen && bootState === "ready" && <ConnectDialog />}
      {shortcutsOpen && <ShortcutsOverlay onClose={() => setShortcutsOpen(false)} />}
      <ContextMenuHost />
      <AppShotHost />
      {bootState === "ready" && <ApprovalCards place="window" />}
      <Notice />
      <UpdateOverlay />
      {/* "What's new" needs no daemon: it also shows over the startup and connect screens. */}
      {screen.value && (bootState === "ready" || screen.value === "whatsNew") && (
        <PanelClosing.Provider value={screen.closing}>
          <Suspense fallback={null}>
            {screen.value === "settings" ? <SettingsScreen /> : screen.value === "usage" ? <UsageScreen /> : screen.value === "artifacts" ? <ArtifactsScreen /> : <WhatsNew />}
          </Suspense>
        </PanelClosing.Provider>
      )}
    </div>
  );
}

/** Right edge of the sidebar: drag, arrow keys when focused, double click for the default width. */
function SidebarResizer({ width, onChange }: { width: number; onChange: (width: number) => void }) {
  const t = useT();
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const commit = (next: number) => {
    const value = clampSidebarWidth(next);
    onChange(value);
    saveSidebarWidth(value);
  };
  
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t.shell.resizeSidebar}
      aria-valuenow={width}
      aria-valuemin={SIDEBAR_MIN}
      aria-valuemax={SIDEBAR_MAX}
      tabIndex={0}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (drag.current) onChange(clampSidebarWidth(drag.current.width + e.clientX - drag.current.x));
      }}
      onPointerUp={(e) => {
        if (!drag.current) return;
        commit(drag.current.width + e.clientX - drag.current.x);
        drag.current = null;
        setDragging(false);
      }}
      onLostPointerCapture={() => {
        drag.current = null;
        setDragging(false);
      }}
      onDoubleClick={() => commit(SIDEBAR_DEFAULT)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") commit(width - 24);
        else if (e.key === "ArrowRight") commit(width + 24);
        else return;
        e.preventDefault();
      }}
      className="group absolute top-3 -right-1.5 bottom-3 z-10 flex w-3 cursor-col-resize justify-center outline-none"
    >
      <span
        className={cx(
          "my-auto h-12 w-1 rounded-full transition-colors",
          dragging ? "bg-white/80" : "bg-transparent group-hover:bg-white/40 group-focus-visible:bg-glow",
        )}
      />
    </div>
  );
}
