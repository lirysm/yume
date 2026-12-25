import { useSyncExternalStore } from "react";
import { getT } from "../i18n/index.ts";
import { PERIODS } from "../lib/usage.ts";
import { browserStorage, compareVersions, markReleasesSeen, panelInFront, releasesToAnnounce, WaitingReleases, type Release } from "../lib/whats-new.ts";
import { isTheme, type Theme } from "../lib/themes.ts";
import type { Contender } from "../lib/compare.ts";
import { finishedSince, prunePins, toggleId } from "../lib/sidebar.ts";
import {
  applyMessageEvent,
  findModel,
  titleFrom,
  type CompactOutcome,
  type Comparison,
  type DaemonEvent,
  type DaemonInfo,
  type DesignKind,
  type ExecutionMode,
  type GitStatus,
  type McpServerInfo,
  type McpToolInfo,
  type McpTransportConfig,
  type Message,
  type MessageHit,
  type ModelOption,
  type PendingApproval,
  type Project,
  type ProviderInfo,
  type ProviderUsage,
  type QueuedMessage,
  type RpcMethod,
  type RpcParams,
  type RpcResult,
  type Settings,
  type Thread,
  type TurnUsage,
  type UsagePeriod,
  type UsageReport,
  type WorktreeLeft,
} from "@yume/protocol";
import { resolveConnection, saveConnection } from "../lib/connection.ts";
import { isPhone } from "../lib/phone.ts";
import { DaemonClient, type ConnectionStatus, type ConnectionTarget } from "../lib/daemon-client.ts";
import { attentionFor, notifyAttention } from "../lib/notify.ts";

export interface Selection {
  providerId: string;
  model: string | null;
}

export interface Draft extends Selection {
  mode: ExecutionMode;
  /** Reasoning effort; null: the agent's own setting. */
  effort: string | null;
  workspace: "root" | "worktree";
}


export interface OutgoingAttachment {
  name: string;
  mime: string;
  size: number;
  dataBase64: string;
  /** Local preview (images), revoked after sending. */
  previewUrl?: string;
}

/** What the composer holds for one thread, kept when the view changes. */
export interface ComposerDraft {
  text: string;
  files: OutgoingAttachment[];
  /** What the message asks to be designed. */
  design?: DesignKind;
}

/** Draft key of the next thread (the home screen), apart from every thread's own. */
export const NEW_DRAFT = "__new__";

/** Target of a new thread that has no project yet (it runs in the scratch folder). */
export const NO_PROJECT = "__no_project__";

export type Screen = "settings" | "usage" | "whatsNew" | "artifacts";
export type SettingsPane = "general" | "agents" | "prompts" | "shortcuts" | "connection" | "about";

export interface AppState {
  boot: "resolving" | "no-daemon" | "ready";
  connection: ConnectionStatus;
  target: ConnectionTarget | null;
  /** Why the last connection attempt failed (token rejected, unreachable), shown on the connect screen. */
  connectError: string | null;
  /** "Connect to another computer" dialog, over the app. */
  connectOpen: boolean;
  /** On a phone, which shows one screen at a time: the list of threads is the one. */
  phoneList: boolean;
  providers: ProviderInfo[];
  projects: Project[];
  threads: Thread[];
  messages: Record<string, Message[]>;
  /** Queued messages per thread (sent while a turn was running). */
  queues: Record<string, QueuedMessage[] | undefined>;
  /** Requests waiting for an answer in every thread, oldest first. */
  approvals: PendingApproval[];
  /** Requests put aside for later (their ids): they still wait, without their card. */
  laterApprovals: string[];
  lastUsage: Record<string, TurnUsage | undefined>;
  turnErrors: Record<string, string | undefined>;
  /** Why a thread's messages could not be loaded (shown with Retry in the thread view). */
  loadErrors: Record<string, string | undefined>;
  activeProjectId: string | null;
  activeThreadId: string | null;
  comparisons: Comparison[];
  /** Comparison on screen, while no thread is open. */
  activeComparisonId: string | null;
  /** Agents that get the next message side by side; null: it starts a single thread. */
  lineup: Contender[] | null;
  /** Worktrees the last archived contenders keep, and why. */
  worktreesLeft: WorktreeLeft[];
  /** File a reply leads to, until the Files tool shows it. */
  fileToShow: { threadId: string; path: string } | null;
  /** Provider, model, mode and workspace of the next thread. */
  draft: Draft;
  daemon: DaemonInfo | null;
  /** Thread side panels (remembered across sessions): the tools panel and the terminal below the thread. */
  panels: { tools: boolean; terminal: boolean };
  /** Tab of the tools panel (remembered). */
  tool: Tool;
  git: Record<string, GitStatus | undefined>;
  gitErrors: Record<string, string | undefined>;
  /** File shown in the diff viewer, per thread. */
  diffPath: Record<string, string | undefined>;
  mcpOpen: boolean;
  mcpServers: McpServerInfo[];
  mcpTools: Record<string, McpToolInfo[] | undefined>;
  search: string;
  /** Pinned threads, newest pin first (remembered on this computer). */
  pinnedThreads: string[];
  /** Threads that finished out of sight, until they are opened (remembered on this computer). */
  unread: string[];
  /** The archive is open at the bottom of the sidebar. */
  showArchived: boolean;
  /** What was just archived, while it can be taken back. */
  justArchived: JustArchived | null;
  /** Project picker of the home screen: its list, or the form to add one. */
  projectPicker: "list" | "add" | null;
  theme: Theme;
  /** Daemon settings (Settings panel). */
  settings: Settings | null;
  /** Subscription usage per provider (Usage screen), null until first loaded. */
  usage: ProviderUsage[] | null;
  /** Usage read in progress: "all" or one provider id. */
  usageBusy: string | null;
  /** Usage screen, null until loaded. Of the previous period (see `period`) while `usagePeriod` loads. */
  usageReport: UsageReport | null;
  /** Why the report could not be loaded (an older daemon, a lost connection): shown with Retry. */
  usageReportError: string | null;
  usagePeriod: UsagePeriod;
  /** Full-screen panel open over the app. */
  screen: Screen | null;
  /** Pane Settings opens on ("agents" from the model picker), null for the first one. */
  settingsPane: SettingsPane | null;
  /** Versions shown by "What's new" (newest first). */
  whatsNew: Release[];
  /** Unsent composer text and files, per thread id (NEW_DRAFT for the next thread). */
  drafts: Record<string, ComposerDraft | undefined>;
  /** Drafts on their way to the agent, with what their send is doing now (same keys). */
  sending: Record<string, SendPhase | undefined>;
  /** Why the last send of a draft failed, until the next one (same keys). */
  sendErrors: Record<string, string | undefined>;
  /** What just failed, for actions with no place of their own to say it; a new object each time. */
  notice: { text: string } | null;
  /** Whether each project folder is a git repository (worktrees need one); unknown until checked. */
  projectGit: Record<string, boolean | undefined>;
  /** Message to bring into view (picked in the search), until its thread has shown it. */
  jump: MessageJump | null;
  /** The Bakus are on screen; one of them has the screen to itself when its thread is the active one. */
  den: boolean;
}

/** Threads that were archived together, and what was on screen if they were. */
export interface JustArchived {
  title: string;
  threadIds: string[];
  open: { threadId: string } | { comparisonId: string } | null;
}

export type MessageJump = Pick<MessageHit, "threadId" | "messageId" | "match">;

export type Tool = "files" | "browser" | "git" | "artifacts";
export const TOOLS: Tool[] = ["files", "browser", "git", "artifacts"];

const initial: AppState = {
  boot: "resolving",
  connection: { state: "idle" },
  target: null,
  connectError: null,
  connectOpen: false,
  phoneList: true,
  providers: [],
  projects: [],
  threads: [],
  messages: {},
  queues: {},
  approvals: [],
  laterApprovals: [],
  lastUsage: {},
  turnErrors: {},
  loadErrors: {},
  activeProjectId: null,
  activeThreadId: null,
  comparisons: [],
  activeComparisonId: null,
  lineup: null,
  worktreesLeft: [],
  fileToShow: null,
  // Ask until the settings load: a new install starts there (the daemon keeps a saved choice).
  draft: { providerId: "claude-code", model: "opus", mode: "approval-required", effort: null, workspace: "root" },
  daemon: null,
  panels: readPanels(),
  tool: readTool(),
  git: {},
  gitErrors: {},
  diffPath: {},
  mcpOpen: false,
  mcpServers: [],
  mcpTools: {},
  search: "",
  pinnedThreads: readIds("yume.pinned"),
  unread: readIds("yume.unread"),
  showArchived: false,
  justArchived: null,
  projectPicker: null,
  theme: readTheme(),
  settings: null,
  usage: null,
  usageBusy: null,
  usageReport: null,
  usageReportError: null,
  usagePeriod: readPeriod(),
  screen: null,
  settingsPane: null,
  whatsNew: [],
  drafts: {},
  sending: {},
  sendErrors: {},
  notice: null,
  projectGit: {},
  jump: null,
  den: false,
};

function readTheme(): Theme {
  const stored = readJson<unknown>("yume.theme", "day");
  
  return isTheme(stored) ? stored : "day";
}

export function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function readIds(key: string): string[] {
  const saved = readJson<unknown>(key, []);
  
  return Array.isArray(saved) ? saved.filter((x): x is string => typeof x === "string") : [];
}

function readPeriod(): UsagePeriod {
  const saved = readJson<unknown>("yume.usagePeriod", "30d");
  
  return PERIODS.find((p) => p === saved) ?? "30d";
}

/** Panels as saved; before 0.2.3 the Git panel had its own flag, it now opens the tools panel. */
function readPanels(): AppState["panels"] {
  const saved = readJson<{ tools?: unknown; git?: unknown; terminal?: unknown }>("yume.panels", {});
  
  return { tools: Boolean(saved.tools ?? saved.git), terminal: Boolean(saved.terminal) };
}

function readTool(): Tool {
  const saved = readJson<unknown>("yume.tool", null);
  
  if (TOOLS.includes(saved as Tool)) return saved as Tool;
  // Someone who had the Git panel open finds it again.
  return readJson<{ git?: unknown }>("yume.panels", {}).git ? "git" : "files";
}

export function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage unavailable: setting not remembered
  }
}

let state: AppState = initial;

const listeners = new Set<() => void>();

let client: DaemonClient | null = null;

const subscribed = new Set<string>();

export function set(patch: Partial<AppState> | ((s: AppState) => Partial<AppState>)) {
  state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
  
  for (const l of listeners) l();
}

export function useApp<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => selector(state),
  );
}

export const getState = () => state;

function rpc() {
  if (!client) throw new Error(getT().connection.notConnected);
  
  return client;
}

/** Direct RPC, for components that manage their own state (terminal, diff). */
export function call<M extends RpcMethod>(method: M, params: RpcParams<M>, timeoutMs?: number): Promise<RpcResult<M>> {
  return rpc().call(method, params, timeoutMs);
}

const eventListeners = new Set<(e: DaemonEvent) => void>();
/** Raw subscription to daemon events (terminal). */
export function onDaemonEvent(fn: (e: DaemonEvent) => void) {
  eventListeners.add(fn);
  
  return () => {
    eventListeners.delete(fn);
  };
}

/* ------------------------------------------------------------------ */
/* Connection                                                          */
/* ------------------------------------------------------------------ */

export async function boot() {
  set({ boot: "resolving", connectError: null });
  // Decided before the daemon answers: the notes show even on the connect screen.
  announceReleases(null);
  const target = await resolveConnection();
  
  if (!target) {
    set({ boot: "no-daemon" });
    return;
  }
  
  const error = await connectTo(target);
  // A saved address that no longer answers, or a rejected token: the connect screen says why.
  if (error) set({ boot: "no-daemon", target, connectError: error });
}

/** How long a first connection may take before it counts as unreachable. */
const CONNECT_TIMEOUT = 10_000;

/**
 * Connects to a Yume service and resolves once it accepts (null) or first refuses (the reason:
 * token rejected, unreachable, incompatible). The app switches over only on success, so a wrong
 * address or token never leaves an empty app. `remember` saves it for the next launches.
 */
export function connectTo(target: ConnectionTarget, remember = false): Promise<string | null> {
  const next = new DaemonClient(target);
  // The first connection is the app's right away (calls made meanwhile fail softly); a switch
  // keeps the current one until the new one is accepted.
  if (!client) client = next;
  
  return new Promise((resolve) => {
    let done = false;
    
    const settle = (error: string | null) => {
      if (done) return;
      done = true;
      off();
      clearTimeout(timer);
      if (error) {
        next.close();
        
        if (client === next) client = null;
      } else adopt(next, target, remember);
      resolve(error);
    };
    const off = next.onStatus((status) => {
      if (status.state === "open") settle(null);
      else if (status.state === "closed") settle(status.reason);
    });
    
    const timer = setTimeout(() => settle(getT().connection.unreachable), CONNECT_TIMEOUT);
    
    next.connect();
  });
}

/** Makes an accepted client the app's connection; data of another computer is dropped. */
function adopt(next: DaemonClient, target: ConnectionTarget, remember: boolean) {
  if (remember) saveConnection(target);
  const switching = state.target !== null && state.target.url !== target.url;
  
  if (client && client !== next) client.close();
  
  subscribed.clear();
  client = next;
  
  // Listeners of a replaced client stay quiet: its last "closed" must not reach the new state.
  next.onStatus((connection) => {
    if (client === next) set(connection.state === "open" ? { connection, daemon: connection.daemon } : { connection });
  });
  
  next.onEvent((e) => {
    if (client === next) onEvent(e);
  });
  
  // Added while the hello frame is handled: it runs right after, then on every reconnection.
  let first = switching || state.boot !== "ready";
  
  next.onOpen(() => {
    if (client !== next) return;
    // Lost on the way: the next connection loads again.
    loadAll(first).catch(() => {});
    first = false;
  });
  
  const connection = next.status;
  
  set({
    ...(switching
      ? {
          providers: [],
          projects: [],
          threads: [],
          messages: {},
          queues: {},
          approvals: [],
          lastUsage: {},
          turnErrors: {},
          loadErrors: {},
          activeProjectId: null,
          activeThreadId: null,
          den: false,
          comparisons: [],
          activeComparisonId: null,
          lineup: null,
          worktreesLeft: [],
          justArchived: null,
          git: {},
          gitErrors: {},
          diffPath: {},
          mcpServers: [],
          mcpTools: {},
          settings: null,
          usage: null,
          usageReport: null,
          usageReportError: null,
        }
      : {}),
    target,
    boot: "ready",
    connectError: null,
    connectOpen: false,
    connection,
    ...(connection.state === "open" ? { daemon: connection.daemon } : {}),
  });
}

/** Back to this computer's own Yume service: the saved remote address is forgotten. */
export function connectLocal() {
  saveConnection(null);
  
  void boot();
}

/** Retries at once, or drops a connection that no longer answers: a phone is back on the app. */
export function wakeConnection() {
  client?.wake();
}

/** The list of threads on a phone: nothing else is on screen any more. */
export function showList() {
  set({ phoneList: true, activeThreadId: null, activeComparisonId: null, den: false });
}

/** Shows or hides the "Connect to another computer" dialog. */
export function openConnect(open = true) {
  set({ connectOpen: open });
}

/** The user picked an agent or a mode for the next thread: settings no longer override it. */
let draftTouched = false;

/** Settles once the agents are detected, and the draft has the right one. */
let agentsKnown: Promise<void> = Promise.resolve();

/** Before 0.5 a daemon cannot compare agents, nor tell which requests wait. */
export const isOldDaemon = (s: AppState) => s.daemon !== null && compareVersions(s.daemon.version, "0.5.0") < 0;

const APPROVALS_MS = 3000;
let approvalsTimer: ReturnType<typeof setInterval> | undefined;

/** Asks an old daemon for the requests that wait, as long as an agent may have one. */
async function readApprovals(c: DaemonClient) {
  if (client !== c || (!state.approvals.length && !state.threads.some((t) => t.status === "running"))) return;
  
  const now = await c.call("approvals.list", {}).catch(() => null);
  
  if (!now || client !== c) return;
  
  const before = state.approvals;
  const idsOf = (list: PendingApproval[], threadId: string) => list.flatMap((a) => (a.threadId === threadId ? [a.requestId] : [])).join();
  
  for (const threadId of new Set([...before, ...now].map((a) => a.threadId))) {
    if (idsOf(before, threadId) !== idsOf(now, threadId)) onEvent({ type: "thread.approvals", threadId, approvals: now.filter((a) => a.threadId === threadId) });
  }
}

/**
 * Reads everything on each connection. The first one opens the latest thread; the next ones leave
 * the view where it is. Each answer goes in as it comes: the threads do not wait for the agents to
 * be detected, and an event is never overwritten by an older list.
 */
async function loadAll(first: boolean) {
  const c = rpc();
  // Apart from the rest, to be in place before the first change the daemon announces.
  void c.call("approvals.list", {}).then((approvals) => client === c && set({ approvals }), () => {});
  clearInterval(approvalsTimer);
  if (isOldDaemon(state)) approvalsTimer = setInterval(() => void readApprovals(c), APPROVALS_MS);
  
  subscribed.clear();
  
  const work = Promise.all([
    c.call("projects.list", {}).then((projects) => set({ projects })),
    c.call("threads.list", { includeArchived: true }).then((threads) => {
      markFinished(threads);
      set({ threads });
    }),
    // An older daemon has no comparisons.
    c.call("compare.list", {}).then((comparisons) => set({ comparisons }), () => {}),
  ]).then(() => openAfterLoad(first));
  
  const agents = Promise.all([
    c.call("providers.list", {}).then((providers) => set({ providers })),
    // An older daemon has no settings: the app still loads, with the default ones.
    c.call("settings.get", {}).then((settings) => set({ settings }), () => {}),
  ]).then(() => set((s) => ({ draft: loadedDraft(s) })));
  
  agentsKnown = agents.catch(() => {});
  
  await Promise.all([work, agents, c.call("mcp.list", {}).then((mcpServers) => set({ mcpServers }))]);
}

function openAfterLoad(first: boolean): Promise<void> | undefined {
  const { projects, threads, comparisons } = state;
  
  announceReleases(projects.length > 0 || threads.length > 0);
  
  const known = (id: string) => id === NO_PROJECT || projects.some((p) => p.id === id);
  const open = threads.find((t) => t.id === state.activeThreadId) ?? (first && !isPhone() ? threads.find((t) => !t.archivedAt && !t.bakuId) : undefined);
  const activeProjectId = state.activeProjectId && known(state.activeProjectId) ? state.activeProjectId : projects.find((p) => !p.scratch)?.id ?? NO_PROJECT;
  // The latest thread is one of several contenders: back to the comparison they belong to.
  const comparison = comparisons.find((c) => c.id === state.activeComparisonId || (!state.activeThreadId && open && c.threadIds.includes(open.id)));
  
  set({ activeProjectId, activeThreadId: comparison ? null : (open?.id ?? null), activeComparisonId: comparison?.id ?? null });
  
  return comparison ? selectComparison(comparison.id) : open && selectThread(open.id);
}

/** What the user picked for the next thread, else the defaults of the settings. */
function loadedDraft({ draft, providers, settings }: AppState): Draft {
  if (draftTouched && providers.some((p) => p.id === draft.providerId && p.availability.state === "ready" && p.enabled !== false)) return draft;
  
  return {
    ...draft,
    ...pickDefault(providers, settings),
    mode: draftTouched ? draft.mode : settings?.defaultMode ?? draft.mode,
    effort: draftTouched ? draft.effort : settings?.defaultEffort ?? null,
  };
}

/** Agent of a new thread: the default one of the settings, else the first ready and enabled agent. */
function pickDefault(providers: ProviderInfo[], settings: Settings | null): Selection {
  const ready = providers.filter((x) => x.availability.state === "ready");
  const enabled = ready.filter((x) => x.enabled !== false);
  const p =
    enabled.find((x) => x.id === settings?.defaultProviderId) ??
    enabled.find((x) => x.id !== "mock") ??
    enabled[0] ??
    ready.find((x) => x.id !== "mock") ??
    ready[0];
  
  return { providerId: p?.id ?? "claude-code", model: p?.defaultModel ?? null };
}

/* ------------------------------------------------------------------ */
/* Events                                                              */
/* ------------------------------------------------------------------ */

function onEvent(e: DaemonEvent) {
  for (const fn of eventListeners) fn(e);
  // A turn ended or an approval waits while Yume is in the background: a desktop notification.
  const attention = attentionFor(e, state.threads);
  
  if (attention) {
    notifyAttention(attention, getT().notify[attention.kind], showThread);
  }
  
  switch (e.type) {
    case "project.updated":
      set((s) => ({ projects: upsert(s.projects, e.project).sort((a, b) => b.updatedAt - a.updatedAt) }));
      return;
    case "project.deleted":
      forgetProject(e.projectId);
      return;
    case "thread.updated":
      markFinished([e.thread]);
      set((s) => ({ threads: upsert(s.threads, e.thread).sort((a, b) => b.updatedAt - a.updatedAt) }));
      return;
    case "thread.deleted":
      set((s) => ({
        threads: s.threads.filter((t) => t.id !== e.threadId),
        activeThreadId: s.activeThreadId === e.threadId ? null : s.activeThreadId,
      }));
      return;
    case "compare.updated":
      set((s) => ({ comparisons: upsert(s.comparisons, e.comparison) }));
      return;
    case "compare.deleted": {
      const open = state.activeComparisonId === e.comparisonId;
      set((s) => ({ comparisons: s.comparisons.filter((c) => c.id !== e.comparisonId), ...(open ? { activeComparisonId: null } : {}) }));
      if (open && state.threads.some((t) => t.id === e.leftThreadId)) void selectThread(e.leftThreadId);
      return;
    }
    case "thread.queue":
      set((s) => ({ queues: { ...s.queues, [e.threadId]: e.queue.length ? e.queue : undefined } }));
      return;
    case "thread.approvals":
      set((s) => ({
        approvals: s.approvals
          .filter((a) => a.threadId !== e.threadId)
          .concat(e.approvals)
          .sort((a, b) => a.createdAt - b.createdAt),
      }));
      return;
    case "turn.started":
      set((s) => ({ turnErrors: { ...s.turnErrors, [e.threadId]: undefined } }));
      return;
    case "turn.completed":
      set((s) => ({ lastUsage: { ...s.lastUsage, [e.threadId]: e.usage } }));
      if (state.screen === "usage") {
        void loadUsageReport();
        void loadUsage({ silent: true });
      }
      return;
    case "turn.failed":
      set((s) => ({ turnErrors: { ...s.turnErrors, [e.threadId]: e.error } }));
      return;
    case "message.created":
    case "message.delta":
    case "message.part":
    case "message.completed":
    case "messages.removed": {
      const threadId = e.type === "message.created" ? e.message.threadId : e.threadId;
      set((s) => {
        const current = s.messages[threadId];
        if (!current) return {};
        return { messages: { ...s.messages, [threadId]: applyMessageEvent(current, e) } };
      });
      return;
    }
    case "settings.updated":
      set({ settings: e.settings });
      // Enabled agents changed: reload the list (the `enabled` flags).
      void refreshProviders().catch(() => {});
      return;
    case "providers.changed":
      void refreshProviders().catch(() => {});
      return;
    case "mcp.updated":
      set((s) => ({ mcpServers: upsert(s.mcpServers, e.server) }));
      return;
    case "git.changed":
      if (state.panels.tools && e.threadId === state.activeThreadId) scheduleGitRefresh(e.threadId);
      return;
    default:
      return;
  }
}

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  
  if (i === -1) return [item, ...list];
  
  const next = [...list];
  
  next[i] = item;
  
  return next;
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

/** Runs an action nobody waits for (menu entries, pickers, Stop): its failure shows as a notice. */
export function attempt(work: Promise<unknown>) {
  work.catch((err: unknown) => showNotice(err instanceof Error ? err.message : String(err)));
}

export function showNotice(text: string) {
  set({ notice: { text } });
}

export function dismissNotice() {
  set({ notice: null });
}

function setUnread(threadIds: string[]) {
  const unread = prunePins(threadIds, state.threads.map((t) => t.id));
  writeJson("yume.unread", unread);
  set({ unread });
}

/** `now`: threads as the daemon just told them. */
function markFinished(now: Thread[]) {
  const onScreen = state.comparisons.find((c) => c.id === state.activeComparisonId)?.threadIds ?? [state.activeThreadId];
  const finished = finishedSince(state.threads, now).filter((id) => !onScreen.includes(id) && !state.unread.includes(id));
  
  if (finished.length) setUnread([...state.unread, ...finished]);
}

function markRead(threadIds: string[]) {
  if (state.unread.some((id) => threadIds.includes(id))) setUnread(state.unread.filter((id) => !threadIds.includes(id)));
}

/** Shows the Bakus. */
export function openDen() {
  set({ den: true, activeThreadId: null, activeComparisonId: null, phoneList: false });
}

const ofBaku = (threadId: string) => Boolean(state.threads.find((t) => t.id === threadId)?.bakuId);

export async function selectThread(threadId: string) {
  const thread = state.threads.find((t) => t.id === threadId);
  // The conversation of a Baku has no place in the sidebar, nor a project of its own.
  const listed = thread && !thread.bakuId;
  
  set({ activeThreadId: threadId, activeComparisonId: null, den: false, phoneList: false, ...(listed ? { activeProjectId: thread.projectId } : {}) });
  markRead([threadId]);
  
  await loadThread(threadId);
}

/** Opens a thread in front of whatever covers it: the user comes from a notification. */
export function showThread(threadId: string) {
  set({ screen: null, settingsPane: null, mcpOpen: false });
  
  void selectThread(threadId);
}

/** Opens a comparison in place of a thread, and follows all its contenders. */
export async function selectComparison(comparisonId: string) {
  const comparison = state.comparisons.find((c) => c.id === comparisonId);
  
  if (!comparison) return;
  
  set({ activeComparisonId: comparisonId, activeThreadId: null, den: false, phoneList: false, activeProjectId: comparison.projectId });
  markRead(comparison.threadIds);
  
  await Promise.all(comparison.threadIds.map(loadThread));
}

/** Loads a thread's messages and follows its events from now on. */
export async function loadThread(threadId: string) {
  const thread = state.threads.find((t) => t.id === threadId);
  
  if (state.loadErrors[threadId]) set((s) => ({ loadErrors: { ...s.loadErrors, [threadId]: undefined } }));
  
  try {
    const c = rpc();
    if (!subscribed.has(threadId)) {
      subscribed.add(threadId);
      try {
        await c.call("threads.subscribe", { threadId });
      } catch (err) {
        subscribed.delete(threadId);
        throw err;
      }
    }
    
    if (state.panels.tools) void refreshGit(threadId);
    // Each answer goes in as it comes: the events that follow it build on it.
    await Promise.all([
      c.call("threads.messages", { threadId }).then((messages) => set((s) => ({ messages: { ...s.messages, [threadId]: messages } }))),
      c.call("threads.queue", { threadId }).then((queue) => set((s) => ({ queues: { ...s.queues, [threadId]: queue.length ? queue : undefined } }))),
    ]);
    
    if (thread?.status === "error" && !state.turnErrors[threadId]) {
      const { error } = await c.call("threads.failure", { threadId }).catch(() => ({ error: null }));
      if (error) set((s) => ({ turnErrors: { ...s.turnErrors, [threadId]: error } }));
    }
  } catch (err) {
    // Shown in the thread view with Retry, instead of an empty thread.
    set((s) => ({ loadErrors: { ...s.loadErrors, [threadId]: err instanceof Error ? err.message : String(err) } }));
  }
}

/** Opens a thread at one of its messages. */
export async function openMessage({ threadId, messageId, match }: MessageJump) {
  await selectThread(threadId);
  
  if (state.activeThreadId === threadId) set({ jump: { threadId, messageId, match } });
}

export function endJump() {
  set({ jump: null });
}

export function startNewThread(projectId?: string) {
  set((s) => ({ activeThreadId: null, activeComparisonId: null, den: false, phoneList: false, projectPicker: null, activeProjectId: projectId ?? s.activeProjectId ?? NO_PROJECT }));
}

/** True when the active target is "no project" (the scratch folder). */
export function isNoProject(s: AppState = state): boolean {
  return s.activeProjectId === NO_PROJECT || Boolean(s.projects.find((p) => p.id === s.activeProjectId)?.scratch);
}

/** New thread without a project. */
export function startScratchThread() {
  set((s) => ({ activeThreadId: null, activeComparisonId: null, den: false, phoneList: false, projectPicker: null, activeProjectId: NO_PROJECT, draft: { ...s.draft, workspace: "root" } }));
}

/** Target project of the next thread (the Welcome picker): stays on the new thread screen. */
export function selectProject(projectId: string) {
  if (projectId === NO_PROJECT || state.projects.find((p) => p.id === projectId)?.scratch) {
    startScratchThread();
    return;
  }
  startNewThread(projectId);
}

/** Shows the project picker of the home screen, to choose, rename or remove one, or right on the form to add one. */
export function openProjectPicker(show: "list" | "add") {
  startNewThread();
  
  set({ projectPicker: show });
}

export function closeProjectPicker() {
  set({ projectPicker: null });
}

/** Pins a thread on top of the sidebar, or unpins it; remembered on this computer. */
export function togglePin(threadId: string, on?: boolean) {
  const pinnedThreads = prunePins(toggleId(state.pinnedThreads, threadId, on), state.threads.map((t) => t.id).concat(threadId));
  
  writeJson("yume.pinned", pinnedThreads);
  
  set({ pinnedThreads });
}

export async function createProject(name: string, path: string) {
  const project = await rpc().call("projects.create", { name, path });
  
  set((s) => ({ projects: upsert(s.projects, project), activeProjectId: project.id, activeThreadId: null, activeComparisonId: null, den: false }));
  
  return project;
}

export async function renameProject(projectId: string, name: string) {
  const project = await rpc().call("projects.update", { projectId, name });
  
  set((s) => ({ projects: upsert(s.projects, project) }));
}

/** Forgets the project in Yume (database only): its folder and files stay on disk. */
export async function removeProject(projectId: string) {
  await rpc().call("projects.delete", { projectId }, 60_000);
  
  forgetProject(projectId);
}

function forgetProject(projectId: string) {
  set((s) => {
    const gone = new Set(s.threads.filter((t) => t.projectId === projectId).map((t) => t.id));
    const projects = s.projects.filter((p) => p.id !== projectId);
    
    return {
      projects,
      threads: s.threads.filter((t) => !gone.has(t.id)),
      activeThreadId: s.activeThreadId && gone.has(s.activeThreadId) ? null : s.activeThreadId,
      comparisons: s.comparisons.filter((c) => c.projectId !== projectId),
      activeComparisonId: s.comparisons.some((c) => c.id === s.activeComparisonId && c.projectId === projectId) ? null : s.activeComparisonId,
      activeProjectId: s.activeProjectId === projectId ? (projects.find((p) => !p.scratch)?.id ?? NO_PROJECT) : s.activeProjectId,
    };
  });
}

export async function setSelection(sel: Selection) {
  const threadId = state.activeThreadId;
  
  if (!threadId) {
    draftTouched = true;
    set((s) => ({ draft: { ...s.draft, ...sel } }));
    return;
  }
  
  const thread = await rpc().call("threads.update", { threadId, providerId: sel.providerId, model: sel.model });
  
  set((s) => ({ threads: upsert(s.threads, thread), ...(thread.bakuId ? {} : { draft: { ...s.draft, ...sel } }) }));
}

export async function setMode(mode: ExecutionMode) {
  const threadId = state.activeThreadId;
  
  set((s) => ({ draft: { ...s.draft, mode } }));
  
  if (!threadId) {
    draftTouched = true;
    return;
  }
  
  const thread = await rpc().call("threads.update", { threadId, mode });
  
  set((s) => ({ threads: upsert(s.threads, thread) }));
}

export async function setEffort(effort: string | null) {
  const threadId = state.activeThreadId;
  
  if (!threadId || !ofBaku(threadId)) set((s) => ({ draft: { ...s.draft, effort } }));
  if (!threadId) {
    draftTouched = true;
    return;
  }
  
  const thread = await rpc().call("threads.update", { threadId, effort });
  
  set((s) => ({ threads: upsert(s.threads, thread) }));
}

/** Model entry of a selection (the default one when none is set), as the daemon resolves it. */
export function selectedModel(providers: ProviderInfo[], sel: Selection): ModelOption | undefined {
  const p = providers.find((x) => x.id === sel.providerId);
  
  if (!p) return undefined;
  if (sel.model) return findModel(p.models, sel.model);
  
  return p.models.find((m) => m.id === "") ?? findModel(p.models, p.defaultModel ?? "");
}

export function setWorkspace(workspace: Draft["workspace"]) {
  set((s) => ({ draft: { ...s.draft, workspace } }));
}

/** Makes the thread of a first send, and shows it unless the user went elsewhere meanwhile. */
async function createThread(text: string, onPhase: (phase: SendPhase) => void): Promise<string> {
  const target = state.activeProjectId;
  const scratch = isNoProject();
  
  if (!scratch && !target) throw new Error(getT().project.pickFirst);
  
  const workspace = scratch ? "root" : state.draft.workspace;
  
  onPhase(workspace === "worktree" ? "worktree" : "starting");
  await agentsKnown;
  
  const { providerId, model, mode, effort } = state.draft;
  const thread = await rpc().call(
    "threads.create",
    { projectId: scratch || !target ? undefined : target, providerId, model, mode, effort, workspace, title: workspace === "worktree" ? (titleFrom(text) ?? undefined) : undefined },
    120_000,
  );
  const waiting = !state.activeThreadId && !state.activeComparisonId && !state.den && state.activeProjectId === target;
  
  set((s) => ({ threads: upsert(s.threads, thread), messages: { ...s.messages, [thread.id]: [] }, ...(waiting ? { activeThreadId: thread.id } : {}) }));
  subscribed.add(thread.id);
  rpc().call("threads.subscribe", { threadId: thread.id }).catch(() => subscribed.delete(thread.id));
  return thread.id;
}

/**
 * Sends a message. If a turn is already running, "auto" queues it (sent after the turn)
 * and "steer" stops the turn and restarts right away with this message.
 * `answerTo`: the interface it was sent with.
 */
export async function send(threadId: string, { text, files, design, answerTo }: ComposerDraft & { answerTo?: string }, delivery: "auto" | "steer" = "auto") {
  return rpc().call(
    "threads.send",
    { threadId, text, design, answerTo, delivery, attachments: files.map(({ name, mime, dataBase64 }) => ({ name, mime, dataBase64 })) },
    120_000,
  );
}

/** Sends a message of the user again, with its files. */
export async function resend(message: Message) {
  const text = message.parts.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("\n");
  const design = message.parts.find((p) => p.kind === "design")?.of;
  const answerTo = message.parts.find((p) => p.kind === "answer")?.to;
  
  await rpc().call("threads.send", { threadId: message.threadId, text, design, answerTo, filesOf: message.id, delivery: "auto" }, 120_000);
}

export type SendPhase = "worktree" | "starting" | "sending";
export type DraftSender = (message: ComposerDraft, delivery: "auto" | "steer", onPhase: (phase: SendPhase) => void) => Promise<void>;

/** Draft key of the composer on screen: the open thread's or comparison's, else the next thread's. */
export const draftKeyOf = (s: AppState) => s.activeThreadId ?? s.activeComparisonId ?? NEW_DRAFT;

export function setComposerDraft(key: string, patch: Partial<ComposerDraft>) {
  set((s) => {
    const next = { text: "", files: [], ...s.drafts[key], ...patch };
    const empty = !next.text && !next.files.length && !next.design;
    return { drafts: { ...s.drafts, [key]: empty ? undefined : next } };
  });
}

/** Puts a message back in a draft, before what was written there meanwhile. */
export function returnToDraft(key: string, { text, files, design }: ComposerDraft) {
  const draft = state.drafts[key];
  
  setComposerDraft(key, {
    text: [text, draft?.text.trim()].filter(Boolean).join("\n\n"),
    files: [...files, ...(draft?.files ?? [])],
    design: draft?.design ?? design,
  });
}

/** Clears a draft that is gone. The field was read-only meanwhile, but files or a quote may have come in: they stay. */
function clearDraft(key: string, sent: ComposerDraft) {
  const { text, files } = state.drafts[key] ?? { text: "", files: [] };
  const gone = sent.text.trimEnd();
  
  setComposerDraft(key, {
    text: text.startsWith(gone) ? text.slice(gone.length).trimStart() : text,
    design: undefined,
    files: files.filter((f) => !sent.files.includes(f)),
  });
}

/**
 * Sends the draft under `key` and clears it only once the daemon took it. If the first send of a
 * new thread fails after the thread was made, the draft follows it there, so nothing is lost.
 * `via`: who takes the message in place of the thread on screen.
 */
export async function sendDraft(key: string, delivery: "auto" | "steer" = "auto", via?: DraftSender) {
  const draft: ComposerDraft = state.drafts[key] ?? { text: "", files: [] };
  const { files } = draft;
  const text = draft.text.trim();
  const message = { ...draft, text };
  
  if (state.sending[key] || (!text && !files.length)) return;
  
  const setPhase = (phase?: SendPhase) => set((s) => ({ sending: { ...s.sending, [key]: phase } }));
  
  set((s) => ({ sendErrors: { ...s.sendErrors, [key]: undefined } }));
  
  let threadId = via || key === NEW_DRAFT ? null : key;
  
  try {
    if (via) {
      setPhase("sending");
      await via(message, delivery, setPhase);
    } else {
      threadId ??= await createThread(text, setPhase);
      setPhase("sending");
      await send(threadId, message, delivery);
    }
  } catch (err) {
    const holder = threadId ?? key;
    
    if (holder !== key) {
      returnToDraft(holder, draft);
      clearDraft(key, draft);
    }
    set((s) => ({ sendErrors: { ...s.sendErrors, [holder]: err instanceof Error ? err.message : String(err) } }));
    return;
  } finally {
    setPhase();
  }
  files.forEach((f) => f.previewUrl && URL.revokeObjectURL(f.previewUrl));
  
  clearDraft(key, draft);
}

/** Whether a project's folder is a git repository, asked once per project (older daemons: unknown). */
export async function checkProjectGit(projectId: string) {
  if (state.projectGit[projectId] !== undefined || projectId === NO_PROJECT) return;
  
  try {
    const { isRepo } = await rpc().call("projects.git", { projectId });
    set((s) => ({ projectGit: { ...s.projectGit, [projectId]: isRepo } }));
  } catch {
    // unknown: the worktree choice stays open and the daemon explains if it fails
  }
}

export async function removeQueued(threadId: string, queueId: string) {
  await rpc().call("threads.dequeue", { threadId, queueId });
}

/** Sends a queued message right away (the running turn is steered). */
export async function sendQueuedNow(threadId: string, queueId: string) {
  await rpc().call("threads.promote", { threadId, queueId });
}

/** Has the agent summarize the conversation; a long one takes minutes. */
export async function compactThread(threadId: string): Promise<CompactOutcome> {
  return (await rpc().call("threads.compact", { threadId }, 15 * 60_000)).outcome;
}

export async function interrupt() {
  const threadId = state.activeThreadId;
  
  if (threadId) await rpc().call("threads.interrupt", { threadId });
}

/** `remember`: "Allow for this thread", later requests of the same tool go through without a card. */
export async function respondApproval(threadId: string, requestId: string, decision: "allow" | "deny", remember = false) {
  await rpc().call("approvals.respond", { threadId, requestId, decision, ...(remember ? { remember } : {}) });
  
  // An older daemon does not announce it.
  set((s) => ({ approvals: s.approvals.filter((a) => a.requestId !== requestId) }));
}

/** Puts a request aside: its card leaves, the thread keeps waiting. */
export function postponeApproval(requestId: string) {
  set((s) => ({ laterApprovals: [...s.laterApprovals, requestId] }));
}

/** Brings back the requests put aside. */
export function resumeApprovals() {
  set({ laterApprovals: [] });
}

/** Turns of a thread whose files a rewind can restore. */
export async function threadCheckpoints(threadId: string): Promise<string[]> {
  return rpc().call("threads.checkpoints", { threadId });
}

/** Rewinds to one of the user's messages; its text goes back to the composer. */
export async function rewindThread(threadId: string, messageId: string, restoreFiles: boolean) {
  const result = await rpc().call("threads.rewind", { threadId, messageId, restoreFiles }, 60_000);
  
  set((s) => ({ turnErrors: { ...s.turnErrors, [threadId]: undefined } }));
  
  const files = (result.attachments ?? []).map((a) => ({ ...a, previewUrl: a.mime.startsWith("image/") ? `data:${a.mime};base64,${a.dataBase64}` : undefined }));
  
  returnToDraft(threadId, { text: result.text, files, design: result.design });
  
  return result;
}

export async function renameThread(threadId: string, title: string) {
  const thread = await rpc().call("threads.update", { threadId, title });
  
  set((s) => ({ threads: upsert(s.threads, thread) }));
}

export async function settleThread(threadId: string, removeWorktree: boolean) {
  const thread = await rpc().call("threads.settle", { threadId, removeWorktree }, 60_000);
  
  set((s) => ({ threads: upsert(s.threads, thread) }));
}

export async function reopenThread(threadId: string) {
  const thread = await rpc().call("threads.update", { threadId, archived: false }, 150_000);
  
  set((s) => ({ threads: upsert(s.threads, thread) }));
}

export async function deleteThread(threadId: string) {
  await rpc().call("threads.delete", { threadId }, 60_000);
}

export async function refreshProviders(refresh = false) {
  set({ providers: await rpc().call("providers.list", refresh ? { refresh } : {}) });
}

/* Search, panels, theme */

export function setSearch(search: string) {
  set({ search });
}

export function toggleArchived() {
  set((s) => ({ showArchived: !s.showArchived }));
}

export function togglePanel(panel: keyof AppState["panels"], open?: boolean) {
  const panels = { ...state.panels, [panel]: open ?? !state.panels[panel] };
  
  writeJson("yume.panels", panels);
  set({ panels });
  
  if (panel === "tools" && panels.tools && state.activeThreadId) void refreshGit(state.activeThreadId);
}

/**
 * Shows a tool in the tools panel; the tool already in front closes the panel (shortcut and
 * toolbar buttons toggle, the tab bar only switches: `toggle` false).
 */
export function openTool(tool: Tool, toggle = true) {
  if (toggle && state.panels.tools && state.tool === tool) return togglePanel("tools", false);
  
  writeJson("yume.tool", tool);
  set({ tool });
  togglePanel("tools", true);
}

/** Shows a file of the thread on screen in the Files tool. */
export function showFile(threadId: string, path: string) {
  set({ fileToShow: { threadId, path } });
  openTool("files", false);
}

export type { Theme };

export function setTheme(theme: Theme) {
  writeJson("yume.theme", theme);
  set({ theme });
}

/* Git */

let gitTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleGitRefresh(threadId: string) {
  if (gitTimer) clearTimeout(gitTimer);
  
  gitTimer = setTimeout(() => void refreshGit(threadId), 250);
}

const gitReads = new Map<string, { issued: number; applied: number; pending: number }>();

export async function refreshGit(threadId: string) {
  const reads = gitReads.get(threadId) ?? { issued: 0, applied: 0, pending: 0 };
  const request = ++reads.issued;
  
  reads.pending++;
  gitReads.set(threadId, reads);
  
  const source = client;
  // Accept a usable result while a newer read is still pending. Slow repositories can take longer than the poll interval.
  const apply = () => {
    if (client !== source || request <= reads.applied) return false;
    reads.applied = request;
    return true;
  };
  
  try {
    const status = await rpc().call("git.status", { threadId });
    if (apply()) set((s) => ({ git: { ...s.git, [threadId]: status }, gitErrors: { ...s.gitErrors, [threadId]: undefined } }));
  } catch (err) {
    if (apply()) set((s) => ({ gitErrors: { ...s.gitErrors, [threadId]: err instanceof Error ? err.message : String(err) } }));
  } finally {
    if (--reads.pending === 0) gitReads.delete(threadId);
  }
}

export function showDiff(threadId: string, path: string | undefined) {
  set((s) => ({ diffPath: { ...s.diffPath, [threadId]: path } }));
}

/* MCP */

/** Opens the MCP window in place of any screen, or closes it. */
export function openMcp(open = true) {
  if (!open) {
    set({ mcpOpen: false });
    return showWaitingReleases();
  }
  
  set({ mcpOpen: true, screen: null, settingsPane: null });
  attempt(call("mcp.list", {}).then((mcpServers) => set({ mcpServers })));
}

export async function addMcpServer(name: string, transport: McpTransportConfig) {
  const server = await rpc().call("mcp.add", { name, transport, enabled: true });
  
  set((s) => ({ mcpServers: upsert(s.mcpServers, server) }));
  
  return server;
}

export async function updateMcpServer(serverId: string, patch: { enabled?: boolean; name?: string; transport?: McpTransportConfig }) {
  const server = await rpc().call("mcp.update", { serverId, ...patch });
  
  set((s) => ({ mcpServers: upsert(s.mcpServers, server) }));
  
  return server;
}

/** MCP servers for the footer badge: enabled ones, those connected, and those in error. */
export function mcpSummary(servers: readonly McpServerInfo[]): { enabled: number; connected: number; failing: number } {
  const on = servers.filter((m) => m.enabled);
  
  return {
    enabled: on.length,
    connected: on.filter((m) => m.state.status === "connected").length,
    failing: on.filter((m) => m.state.status === "error").length,
  };
}

export async function removeMcpServer(serverId: string) {
  await rpc().call("mcp.remove", { serverId });
  
  set((s) => ({ mcpServers: s.mcpServers.filter((x) => x.id !== serverId) }));
}

export async function testMcpServer(serverId: string) {
  const server = await rpc().call("mcp.connect", { serverId }, 60_000);
  
  set((s) => ({ mcpServers: upsert(s.mcpServers, server) }));
  
  if (server.state.status === "connected") await loadMcpTools(serverId);
  
  return server;
}

export async function loadMcpTools(serverId: string) {
  const tools = await rpc().call("mcp.tools", { serverId });
  
  set((s) => ({ mcpTools: { ...s.mcpTools, [serverId]: tools } }));
}

/* Settings, usage, screens */

export function openScreen(screen: Screen | null, settingsPane: SettingsPane | null = null) {
  set({ screen, settingsPane });
  
  if (!screen) return showWaitingReleases();
  
  if (screen === "usage") {
    attempt(loadUsage());
    void loadUsageReport();
  }
  // Settings that failed to load (older or unreachable daemon) are retried when the panel opens.
  if (screen === "settings" && !state.settings) void reloadSettings();
}

async function reloadSettings() {
  try {
    set({ settings: await rpc().call("settings.get", {}) });
  } catch {
    // older daemon: Settings shows what it can
  }
}

export async function updateSettings(patch: RpcParams<"settings.update">) {
  const settings = await rpc().call("settings.update", patch);
  
  set({ settings });
  
  if (patch.defaultMode !== undefined && !draftTouched) set((s) => ({ draft: { ...s.draft, mode: settings.defaultMode } }));
  if (patch.defaultEffort !== undefined && !draftTouched) set((s) => ({ draft: { ...s.draft, effort: settings.defaultEffort } }));
  if (patch.defaultProviderId !== undefined || patch.enabledProviders !== undefined) {
    await refreshProviders();
    
    if (!draftTouched || !state.providers.some((p) => p.id === state.draft.providerId && p.enabled !== false)) {
      set((s) => ({ draft: { ...s.draft, ...pickDefault(s.providers, settings) } }));
    }
  }
  return settings;
}

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Reads the usage; `refresh` asks the CLIs again (free), `providerId` alone checks one (Claude: a tiny request). */
/** `silent`: a background refresh of the open Usage screen, no spinner and no error thrown. */
export async function loadUsage(opts: { refresh?: boolean; providerId?: string; silent?: boolean } = {}) {
  const { silent, ...asked } = opts;
  const query = { ...asked, timeZone: timeZone() };
  
  if (silent) {
    if (state.usageBusy !== null) return;
    
    try {
      set({ usage: await rpc().call("usage.list", query, 90_000) });
    } catch {
      // the next tick tries again; the figures on screen stay
    }
    return;
  }
  
  set({ usageBusy: opts.providerId ?? "all" });
  
  try {
    const usage = await rpc().call("usage.list", query, 90_000);
    set({ usage });
  } finally {
    set({ usageBusy: null });
  }
}

/** Last report request: only its answer is shown, so a quick change of period never shows an older one. */
let reportRequest = 0;

/** Tokens and their API equivalent over a period (remembered), cut in the days and hours of this device. */
export async function loadUsageReport(period: UsagePeriod = state.usagePeriod) {
  const request = ++reportRequest;
  
  if (period !== state.usagePeriod) {
    writeJson("yume.usagePeriod", period);
    set({ usagePeriod: period });
  }
  
  // Retrying shows the loading state again, not the last error.
  if (state.usageReportError) set({ usageReportError: null });
  
  try {
    const report = await rpc().call("usage.report", { period, timeZone: timeZone() });
    
    // An answer to an older request (another period, or the same one asked again) is dropped.
    if (request === reportRequest) set({ usageReport: report, usageReportError: null });
  } catch (err) {
    if (request !== reportRequest) return;
    // A report of this period stays shown; one of another period would be wrong.
    set({
      usageReport: state.usageReport?.period === period ? state.usageReport : null,
      usageReportError: err instanceof Error ? err.message : String(err),
    });
  }
}

const seenStorage = browserStorage();
/** Startup decision taken (shown, queued or nothing to show). */
let announced = false;
/** Notes waiting for the panel in front (a screen, the MCP window) to close. */
const waitingReleases = new WaitingReleases();

/** A panel closed: notes that arrived meanwhile take its place, once nothing else is in front. */
function showWaitingReleases() {
  const whatsNew = waitingReleases.next(panelInFront(state));
  
  if (whatsNew) set({ screen: "whatsNew", whatsNew, settingsPane: null });
}

/**
 * Opens "What's new" on the first start after an update. `hasHistory` (projects or threads on the
 * daemon) only matters when this device has no trace of an earlier run; null: not known yet.
 * The version is remembered when the notes are dismissed, not when they are computed.
 */
function announceReleases(hasHistory: boolean | null) {
  if (announced) return;
  
  const releases = releasesToAnnounce(seenStorage, hasHistory);
  
  if (releases === null) return; // fresh device: wait for the daemon's history
  
  announced = true;
  
  if (!releases.length) return markReleasesSeen(seenStorage);
  
  const whatsNew = waitingReleases.offer(releases, panelInFront(state));
  
  if (whatsNew) set({ screen: "whatsNew", whatsNew });
}

/** Closes "What's new" and remembers the current version as seen. */
export function dismissWhatsNew() {
  
  markReleasesSeen(seenStorage);
  
  waitingReleases.clear();
  
  openScreen(null);
}

/** Reopens the notes of the current version (Settings). */
export function showWhatsNew(releases: Release[]) {
  waitingReleases.clear();
  
  set({ screen: "whatsNew", whatsNew: releases });
}
