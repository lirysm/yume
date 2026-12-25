import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonEvent, GitStatus, PendingApproval, Thread } from "@yume/protocol";

type Answer = (params: Record<string, unknown>) => unknown;

/** The fake daemon opens when the test says so, like a slow first connection; `answers` replaces its replies per method. */
const daemon = vi.hoisted(() => ({
  open: null as null | (() => void),
  emit: null as null | ((e: DaemonEvent) => void),
  approvals: [] as PendingApproval[],
  usageAnswer: null as null | (() => Promise<unknown>),
  answers: {} as Record<string, Answer>,
}));

vi.mock("../lib/connection.ts", () => ({
  isTauri: () => false,
  resolveConnection: async () => ({ url: "ws://127.0.0.1:7421/ws", token: "t" }),
  saveConnection: () => undefined,
}));

vi.mock("../lib/daemon-client.ts", () => ({
  DaemonClient: class {
    status: { state: string; daemon?: unknown } = { state: "idle" };
    private statusFns = new Set<(s: unknown) => void>();
    private openFns = new Set<() => void>();
    onStatus(fn: (s: unknown) => void) {
      this.statusFns.add(fn);
      return () => this.statusFns.delete(fn);
    }
    onEvent(fn: (e: DaemonEvent) => void) {
      daemon.emit = fn;
    }
    onOpen(fn: () => void) {
      this.openFns.add(fn);
    }
    // Like the real client: the status turns "open", then the open listeners run.
    connect() {
      daemon.open = () => {
        this.status = { state: "open", daemon: { version: "0.0.0", mode: "local", hostname: "test" } };
        for (const fn of [...this.statusFns]) fn(this.status);
        for (const fn of this.openFns) fn();
      };
    }
    close() {}
    async call(method: string, params: Record<string, unknown>) {
      if (daemon.answers[method]) return daemon.answers[method](params);
      if (method === "projects.list") return [{ id: "prj_1", name: "Yume", path: "/p", scratch: false, createdAt: 0, updatedAt: 0 }];
      if (method === "settings.get") return null;
      if (method === "approvals.list") return daemon.approvals;
      if (method === "usage.report" && daemon.usageAnswer) return daemon.usageAnswer();
      
      return [];
    }
  },
}));

/** A device with no trace of an earlier run: only the daemon's history decides, once it answers. */
async function startFresh(saved: Record<string, unknown> = {}) {
  const data = new Map<string, string>(Object.entries(saved).map(([k, v]) => [k, JSON.stringify(v)]));
  
  vi.stubGlobal("localStorage", { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) });
  vi.resetModules();
  
  const store = await import("./store.ts");
  // The app stays on the startup screen until the daemon accepts the connection.
  const booted = store.boot();
  const connect = async () => {
    await vi.waitFor(() => expect(daemon.open).not.toBeNull());
    daemon.open!();
    await booted;
    await vi.waitFor(() => expect(store.getState().projects).toHaveLength(1));
  };
  
  return { store, connect };
}

beforeEach(() => {
  daemon.open = null;
  daemon.approvals = [];
  daemon.usageAnswer = null;
  daemon.answers = {};
});

describe("What's new after an update", () => {
  it("shows right away when nothing is in front", async () => {
    const { store, connect } = await startFresh();
    
    await connect();
    
    expect(store.getState().screen).toBe("whatsNew");
    expect(store.getState().whatsNew.length).toBeGreaterThan(0);
  });

  it("waits for the MCP window to close, so Escape never closes both", async () => {
    const { store, connect } = await startFresh();
    
    store.openMcp();
    
    await connect();
    
    expect(store.getState().mcpOpen).toBe(true);
    expect(store.getState().screen).toBeNull();
    store.openMcp(false);
    expect(store.getState().screen).toBe("whatsNew");
  });

  it("keeps waiting when Settings hands over to the MCP window", async () => {
    const { store, connect } = await startFresh();
    store.openScreen("settings");
    await connect();
    expect(store.getState().screen).toBe("settings");
    store.openMcp();
    expect(store.getState()).toMatchObject({ screen: null, mcpOpen: true });
    store.openMcp(false);
    expect(store.getState().screen).toBe("whatsNew");
  });

  it("does not come back once dismissed", async () => {
    const { store, connect } = await startFresh();
    
    store.openScreen("usage");
    
    await connect();
    
    store.openScreen(null);
    
    expect(store.getState().screen).toBe("whatsNew");
    
    store.dismissWhatsNew();
    store.openMcp();
    store.openMcp(false);
    
    expect(store.getState().screen).toBeNull();
  });
});

describe("Tools panel", () => {
  it("reopens on Changes for someone who had the 0.2.2 Git panel open", async () => {
    const { store } = await startFresh({ "yume.panels": { git: true, terminal: true } });
    
    expect(store.getState().panels).toEqual({ tools: true, terminal: true });
    expect(store.getState().tool).toBe("git");
  });

  it("starts closed on Files on a fresh device", async () => {
    const { store } = await startFresh();
    
    expect(store.getState().panels).toEqual({ tools: false, terminal: false });
    expect(store.getState().tool).toBe("files");
  });

  it("toggles from the shortcut, switches from the tab bar", async () => {
    const { store } = await startFresh();
    
    store.openTool("browser");
    
    expect(store.getState()).toMatchObject({ tool: "browser", panels: { tools: true } });
    
    store.openTool("git", false);
    
    expect(store.getState()).toMatchObject({ tool: "git", panels: { tools: true } });
    
    store.openTool("git", false);
    
    expect(store.getState().panels.tools).toBe(true);
    
    store.openTool("git");
    
    expect(store.getState().panels.tools).toBe(false);
    
    store.openTool("git");
    
    expect(store.getState()).toMatchObject({ tool: "git", panels: { tools: true } });
  });
});

describe("Changes status", () => {
  const status = (at: number): GitStatus => ({ isRepo: true, branch: "main", upstream: null, ahead: 0, behind: 0, files: [], at });

  it("records a read error, keeps the last snapshot and clears the error on retry", async () => {
    const { store, connect } = await startFresh();
    
    await connect();
    daemon.answers["git.status"] = () => { throw new Error("Git is busy"); };
    await store.refreshGit("thr_1");
    
    expect(store.getState().gitErrors.thr_1).toBe("Git is busy");
    expect(store.getState().git.thr_1).toBeUndefined();

    daemon.answers["git.status"] = () => status(1);
    await store.refreshGit("thr_1");
    expect(store.getState().gitErrors.thr_1).toBeUndefined();

    daemon.answers["git.status"] = () => { throw new Error("Git is busy again"); };
    await store.refreshGit("thr_1");
    
    expect(store.getState().gitErrors.thr_1).toBe("Git is busy again");
    expect(store.getState().git.thr_1).toEqual(status(1));
  });

  it("ignores a slow status that arrives after the latest refresh", async () => {
    const { store, connect } = await startFresh();
    
    await connect();
    let resolve!: (value: GitStatus) => void;
    daemon.answers["git.status"] = () => new Promise<GitStatus>((done) => { resolve = done; });
    const old = store.refreshGit("thr_1");
    daemon.answers["git.status"] = () => status(2);
    await store.refreshGit("thr_1");
    resolve(status(1));
    await old;
    
    expect(store.getState().git.thr_1).toEqual(status(2));
  });

  it("publishes a finished status while the next poll is still pending", async () => {
    const { store, connect } = await startFresh();
    
    await connect();
    const resolve: ((value: GitStatus) => void)[] = [];
    daemon.answers["git.status"] = () => new Promise<GitStatus>((done) => resolve.push(done));
    const first = store.refreshGit("thr_1");
    const second = store.refreshGit("thr_1");
    resolve[0]!(status(1));
    await first;
    expect(store.getState().git.thr_1).toEqual(status(1));
    resolve[1]!(status(2));
    await second;
    
    expect(store.getState().git.thr_1).toEqual(status(2));
  });
});

describe("Message opened from the search", () => {
  it("jumps to the message, unless another thread was opened meanwhile", async () => {
    const { store, connect } = await startFresh();
    
    await connect();
    
    const hit = { threadId: "thr_1", messageId: "msg_1", match: "Café" };
    
    await store.openMessage(hit);
    expect(store.getState()).toMatchObject({ activeThreadId: "thr_1", jump: hit });
    store.endJump();

    const slow = store.openMessage(hit);
    
    await store.selectThread("thr_2");
    await slow;
    expect(store.getState()).toMatchObject({ activeThreadId: "thr_2", jump: null });
  });
});

describe("Requests waiting for an answer", () => {
  const ask = (threadId: string, requestId: string, createdAt: number): PendingApproval => ({ threadId, turnId: "trn_1", requestId, toolName: "Bash", title: "Run tests", createdAt });

  it("starts from the daemon's list, again after a reconnection, and follows its events", async () => {
    daemon.approvals = [ask("thr_1", "r1", 1), ask("thr_2", "r2", 2)];
    
    const { store, connect } = await startFresh();
    const ids = () => store.getState().approvals.map((a) => a.requestId);
    
    await connect();
    expect(ids()).toEqual(["r1", "r2"]);

    daemon.emit!({ type: "thread.approvals", threadId: "thr_1", approvals: [ask("thr_1", "r1", 1), ask("thr_1", "r3", 3)] });
    expect(ids()).toEqual(["r1", "r2", "r3"]);
    daemon.emit!({ type: "thread.approvals", threadId: "thr_1", approvals: [] });
    expect(ids()).toEqual(["r2"]);

    // Answered elsewhere while this client was away.
    daemon.approvals = [ask("thr_3", "r4", 4)];
    daemon.open!();
    
    await vi.waitFor(() => expect(ids()).toEqual(["r4"]));
  });

  it("drops a request as soon as it is answered here", async () => {
    daemon.approvals = [ask("thr_1", "r1", 1), ask("thr_1", "r2", 2)];
    
    const { store, connect } = await startFresh();
    
    await connect();
    await store.respondApproval("thr_1", "r1", "allow");
    
    expect(store.getState().approvals.map((a) => a.requestId)).toEqual(["r2"]);
  });

  it("asks again and again a daemon too old to announce them", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    
    try {
      daemon.answers["threads.list"] = () => [{ id: "thr_1", projectId: "prj_1", title: "Old", status: "running", archivedAt: null, updatedAt: 1 }];
      
      const { store, connect } = await startFresh();
      
      await connect();
      expect(store.getState().approvals).toEqual([]);
      daemon.approvals = [ask("thr_1", "r1", 1)];
      await vi.advanceTimersByTimeAsync(3000);
      expect(store.getState().approvals.map((a) => a.requestId)).toEqual(["r1"]);
      // Answered from another window.
      daemon.approvals = [];
      await vi.advanceTimersByTimeAsync(3000);
      expect(store.getState().approvals).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Usage report", () => {
  const report = (period: string, turns = 1) => ({ period, unit: "day", starts: [0], agents: [{ providerId: "codex", turns }], models: [], pricesAsOf: "2026-12-19" });
  /** usage.report answers when the test says so, in any order. */
  const slowDaemon = () => {
    const answers: ((r: unknown) => void)[] = [];
    daemon.usageAnswer = () => new Promise((r) => answers.push(r));
    return answers;
  };

  it("tells a failed report from one still loading, and retries", async () => {
    const { store, connect } = await startFresh();
    
    await connect();
    // An older daemon does not know the method.
    daemon.usageAnswer = () => Promise.reject(new Error("Unknown method: usage.report"));
    await store.loadUsageReport("30d");
    expect(store.getState()).toMatchObject({ usageReport: null, usageReportError: "Unknown method: usage.report" });

    let answer!: (r: unknown) => void;
    
    daemon.usageAnswer = () => new Promise((r) => (answer = r));
    const retry = store.loadUsageReport();
    // While retrying: loading again, the old error is gone.
    expect(store.getState()).toMatchObject({ usageReport: null, usageReportError: null });
    answer(report("30d"));
    
    await retry;
    expect(store.getState()).toMatchObject({ usageReport: { period: "30d" }, usageReportError: null });
  });

  it("keeps the report of the same period when a refresh fails", async () => {
    const { store, connect } = await startFresh();
    
    await connect();
    daemon.usageAnswer = async () => report("7d");
    await store.loadUsageReport("7d");
    daemon.usageAnswer = () => Promise.reject(new Error("Connection lost"));
    await store.loadUsageReport("7d");
    expect(store.getState()).toMatchObject({ usageReport: { period: "7d" }, usageReportError: "Connection lost" });
    // Another period: the 7 day report would be wrong there.
    await store.loadUsageReport("all");
    expect(store.getState()).toMatchObject({ usageReport: null, usageReportError: "Connection lost" });
  });

  it("keeps the previous report, with its own period, until the new one answers", async () => {
    const { store, connect } = await startFresh();
    
    await connect();
    daemon.usageAnswer = async () => report("7d");
    await store.loadUsageReport("7d");
    expect(store.getState().usageReport).toMatchObject({ period: "7d" });

    const answers = slowDaemon();
    const month = store.loadUsageReport("30d");
    
    // The screen fades it: its period is not the selected one.
    expect(store.getState()).toMatchObject({ usagePeriod: "30d", usageReport: { period: "7d" } });
    // A quick change to all time, which answers first; the late 30 day answer is dropped.
    const all = store.loadUsageReport("all");
    answers[1]!(report("all"));
    await all;
    answers[0]!(report("30d"));
    await month;
    expect(store.getState()).toMatchObject({ usagePeriod: "all", usageReport: { period: "all" } });
  });

  it("keeps the newest answer when the same period is asked twice", async () => {
    const { store, connect } = await startFresh();
    
    await connect();
    
    const answers = slowDaemon();
    const first = store.loadUsageReport("7d");
    const second = store.loadUsageReport("7d");
    
    answers[1]!(report("7d", 2));
    await second;
    answers[0]!(report("7d", 1));
    await first;
    expect(store.getState().usageReport).toMatchObject({ period: "7d", agents: [{ turns: 2 }] });
  });
});

describe("Loading", () => {
  const thread = { id: "thr_1", projectId: "prj_1", title: "Latest", status: "idle", archivedAt: null, updatedAt: 1 };

  it("opens the latest thread without waiting for the agents to be detected", async () => {
    daemon.answers["threads.list"] = () => [thread];
    daemon.answers["providers.list"] = () => new Promise(() => {});
    
    const { store, connect } = await startFresh();
    
    await connect();
    await vi.waitFor(() => expect(store.getState().activeThreadId).toBe("thr_1"));
  });

  it("leaves the new thread screen alone on a reconnection", async () => {
    daemon.answers["threads.list"] = () => [thread];
    
    const { store, connect } = await startFresh();
    
    await connect();
    await vi.waitFor(() => expect(store.getState().activeThreadId).toBe("thr_1"));
    store.startNewThread();
    
    const lists = vi.fn(() => [thread]);
    
    daemon.answers["threads.list"] = lists;
    daemon.open!();
    await vi.waitFor(() => expect(lists).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(store.getState().activeThreadId).toBeNull();
  });

  it("closes a thread deleted while the connection was lost", async () => {
    daemon.answers["threads.list"] = () => [thread];
    
    const { store, connect } = await startFresh();
    
    await connect();
    await vi.waitFor(() => expect(store.getState().activeThreadId).toBe("thr_1"));
    daemon.answers["threads.list"] = () => [];
    daemon.open!();
    await vi.waitFor(() => expect(store.getState().activeThreadId).toBeNull());
  });
});

describe("Threads that finish out of sight", () => {
  const thread = (id: string, status: Thread["status"] = "idle") => ({ id, projectId: "prj_1", title: id, status, archivedAt: null, updatedAt: 1 }) as Thread;
  const finish = (id: string) => daemon.emit!({ type: "thread.updated", thread: thread(id) });

  async function started(comparisons: unknown[] = []) {
    daemon.answers["threads.list"] = () => [thread("open", "running"), thread("a", "running"), thread("b", "running")];
    daemon.answers["compare.list"] = () => comparisons;
    
    const { store, connect } = await startFresh();
    
    await connect();
    await vi.waitFor(() => expect(store.getState().activeThreadId ?? store.getState().activeComparisonId).toBeTruthy());
    
    return { store, unread: () => store.getState().unread };
  }

  it("stay marked until they are opened", async () => {
    const { store, unread } = await started();
    
    finish("open");
    finish("a");
    finish("b");
    
    expect(unread()).toEqual(["a", "b"]);
    await store.selectThread("a");
    expect(unread()).toEqual(["b"]);
    expect(store.readJson("yume.unread", null)).toEqual(["b"]);
  });

  it("are marked too when the connection was lost meanwhile", async () => {
    const { unread } = await started();
    
    daemon.answers["threads.list"] = () => [thread("open"), thread("a"), thread("b", "running")];
    daemon.open!();
    
    await vi.waitFor(() => expect(unread()).toEqual(["a"]));
  });

  it("are not marked in the comparison on screen", async () => {
    const { store, unread } = await started([{ id: "cmp_1", projectId: "prj_1", title: "Compared", threadIds: ["open", "a"] }]);
    
    expect(store.getState().activeComparisonId).toBe("cmp_1");
    
    finish("a");
    finish("b");
    
    expect(unread()).toEqual(["b"]);
  });
});

describe("Opening a running thread", () => {
  it("keeps what is streamed between two answers of the daemon", async () => {
    const thread = { id: "thr_1", projectId: "prj_1", title: "Long reply", status: "running", archivedAt: null, updatedAt: 1 } as Thread;
    const reply = { id: "msg_1", threadId: "thr_1", turnId: "trn_1", role: "assistant", state: "streaming", parts: [{ kind: "text", text: "Once" }], createdAt: 0, updatedAt: 0 };
    
    let queue!: (q: unknown[]) => void;
    
    daemon.answers["threads.messages"] = () => [reply];
    daemon.answers["threads.queue"] = () => new Promise((r) => (queue = r));
    
    const { store, connect } = await startFresh();
    
    await connect();
    daemon.emit!({ type: "thread.updated", thread });
    
    const opened = store.selectThread("thr_1");
    
    await vi.waitFor(() => expect(store.getState().messages.thr_1).toHaveLength(1));
    daemon.emit!({ type: "message.delta", threadId: "thr_1", messageId: "msg_1", partIndex: 0, kind: "text", text: " upon" });
    queue([]);
    
    await opened;
    expect(store.getState().messages.thr_1![0]!.parts).toEqual([{ kind: "text", text: "Once upon" }]);
  });
});

describe("Opening a thread whose last turn failed", () => {
  it("asks why when it was not there to hear it", async () => {
    daemon.answers["threads.list"] = () => [{ id: "thr_1", projectId: "prj_1", title: "Failed", status: "error", archivedAt: null, updatedAt: 1 }];
    daemon.answers["threads.failure"] = () => ({ error: "Not logged in" });
    
    const { store, connect } = await startFresh();
    
    await connect();
    await vi.waitFor(() => expect(store.getState().turnErrors.thr_1).toBe("Not logged in"));
  });
});

describe("First send of a new thread", () => {
  const made = { id: "thr_new", projectId: "prj_1", title: "New thread", status: "idle", archivedAt: null, updatedAt: 2 };
  const other = { ...made, id: "thr_other", updatedAt: 1 };

  /** On the new thread screen, a message typed, and a daemon that makes the thread when the test says so. */
  async function typed(threads: unknown[] = []) {
    daemon.answers["threads.list"] = () => threads;
    
    const { store, connect } = await startFresh();
    
    await connect();
    store.selectProject("prj_1");
    store.setComposerDraft(store.NEW_DRAFT, { text: "Fix the build" });
    
    let create!: () => void;
    
    daemon.answers["threads.create"] = () => new Promise((r) => (create = () => r(made)));
    return { store, create: () => vi.waitFor(() => create()) };
  }

  it("shows the thread it makes", async () => {
    const { store, create } = await typed();
    const sent = store.sendDraft(store.NEW_DRAFT);
    
    expect(store.getState().sending[store.NEW_DRAFT]).toBe("starting");
    
    await create();
    await sent;
    
    expect(store.getState().activeThreadId).toBe("thr_new");
    expect(store.getState().drafts[store.NEW_DRAFT]).toBeUndefined();
    expect(store.getState().sending[store.NEW_DRAFT]).toBeUndefined();
  });

  it("stays on the thread opened while it was being made", async () => {
    const { store, create } = await typed([other]);
    const sent = store.sendDraft(store.NEW_DRAFT);
    
    await store.selectThread("thr_other");
    await create();
    await sent;
    
    expect(store.getState().activeThreadId).toBe("thr_other");
  });

  it("gives a refused message back to its own thread, not to the one on screen", async () => {
    const { store, create } = await typed([other]);
    
    daemon.answers["threads.send"] = () => Promise.reject(new Error("Working folder not found"));
    
    const sent = store.sendDraft(store.NEW_DRAFT);
    await store.selectThread("thr_other");
    
    await create();
    await sent;
    
    const { drafts, sendErrors } = store.getState();
    
    expect(drafts).toMatchObject({ thr_new: { text: "Fix the build" } });
    expect(drafts.thr_other).toBeUndefined();
    expect(sendErrors).toMatchObject({ thr_new: "Working folder not found" });
  });

  it("keeps what was written meanwhile next to a refused message", async () => {
    const { store, create } = await typed();
    let refuse!: () => void;
    
    daemon.answers["threads.send"] = () => new Promise((_, r) => (refuse = () => r(new Error("Busy"))));
    
    const sent = store.sendDraft(store.NEW_DRAFT);
    
    await create();
    await vi.waitFor(() => expect(refuse).toBeDefined());
    store.setComposerDraft("thr_new", { text: "Then the tests" });
    refuse();
    await sent;
    expect(store.getState().drafts.thr_new!.text).toBe("Fix the build\n\nThen the tests");
  });

  it("sends what is to be designed once, and gives it back with a refused message", async () => {
    const { store, create } = await typed();
    const sends: unknown[] = [];
    
    daemon.answers["threads.send"] = ({ design }) => void sends.push(design);
    store.setComposerDraft(store.NEW_DRAFT, { design: "poster" });
    
    const sent = store.sendDraft(store.NEW_DRAFT);
    
    await create();
    await sent;
    
    expect(sends).toEqual(["poster"]);
    expect(store.getState().drafts[store.NEW_DRAFT]).toBeUndefined();

    daemon.answers["threads.send"] = () => Promise.reject(new Error("Busy"));
    store.setComposerDraft("thr_new", { text: "Larger", design: "page" });
    await store.sendDraft("thr_new");
    expect(store.getState().drafts.thr_new).toMatchObject({ text: "Larger", design: "page" });
  });

  it("keeps a file that comes in while the message leaves", async () => {
    const { store, create } = await typed();
    const file = (name: string) => ({ name, mime: "text/plain", dataBase64: "", size: 0 });
    
    store.setComposerDraft(store.NEW_DRAFT, { files: [file("sent.txt")] });
    
    const sent = store.sendDraft(store.NEW_DRAFT);
    
    store.setComposerDraft(store.NEW_DRAFT, { files: [...store.getState().drafts[store.NEW_DRAFT]!.files, file("late.txt")] });
    
    await create();
    await sent;
    
    expect(store.getState().drafts[store.NEW_DRAFT]).toMatchObject({ text: "", files: [{ name: "late.txt" }] });
  });

  it("keeps what is quoted under the text while the message leaves", async () => {
    const { store, create } = await typed();
    const sent = store.sendDraft(store.NEW_DRAFT);
    
    store.setComposerDraft(store.NEW_DRAFT, { text: "Fix the build\n\nMomo:\n> 49 €\n\n" });
    
    await create();
    await sent;
    
    expect(store.getState().drafts[store.NEW_DRAFT]!.text).toBe("Momo:\n> 49 €\n\n");
  });

  it("waits for the agents, then goes to the one of the settings", async () => {
    let detect!: () => void;
    const codex = { id: "codex", label: "Codex", enabled: true, defaultModel: "gpt", models: [], availability: { state: "ready" } };
    
    daemon.answers["providers.list"] = () => new Promise((r) => (detect = () => r([codex])));
    
    const { store } = await typed();
    const asked = vi.fn((_: Record<string, unknown>) => made);
    
    daemon.answers["threads.create"] = asked;
    
    const sent = store.sendDraft(store.NEW_DRAFT);
    
    await Promise.resolve();
    expect(asked).not.toHaveBeenCalled();
    detect();
    await sent;
    expect(asked.mock.calls[0]![0]).toMatchObject({ providerId: "codex", model: "gpt" });
  });

  it("goes out once, even asked twice", async () => {
    const { store, create } = await typed();
    const asked = vi.fn(daemon.answers["threads.create"]);
    
    daemon.answers["threads.create"] = asked;
    
    const sent = store.sendDraft(store.NEW_DRAFT);
    
    await store.sendDraft(store.NEW_DRAFT);
    await create();
    await sent;
    
    expect(asked).toHaveBeenCalledOnce();
  });
});

describe("Comparison", () => {
  it("makes way for the contender left, once the others are deleted", async () => {
    const [a, b] = ["thr_1", "thr_2"].map((id) => ({ id, projectId: "prj_1", status: "idle", archivedAt: null }) as Thread);
    
    daemon.answers["threads.list"] = () => [a, b];
    daemon.answers["compare.list"] = () => [{ id: "cmp_1", projectId: "prj_1", title: "Dark mode", threadIds: ["thr_1", "thr_2"], keptThreadId: null }];
    
    const { store, connect } = await startFresh();
    
    await connect();
    await vi.waitFor(() => expect(store.getState().comparisons).toHaveLength(1));
    await store.selectComparison("cmp_1");
    // In the order the daemon tells it.
    daemon.emit!({ type: "compare.deleted", comparisonId: "cmp_1", leftThreadId: "thr_2" });
    daemon.emit!({ type: "thread.deleted", threadId: "thr_1", projectId: "prj_1" });
    expect(store.getState()).toMatchObject({ comparisons: [], activeComparisonId: null, activeThreadId: "thr_2" });
  });
});

describe("Bakus", () => {
  const own = { id: "thr_1", projectId: "prj_1", status: "idle", archivedAt: null } as Thread;
  const room = { id: "thr_b", projectId: "prj_0", status: "idle", archivedAt: null, bakuId: "baku_1" } as Thread;

  it("never opens the room of a Baku on its own at startup", async () => {
    daemon.answers["threads.list"] = () => [{ ...room, projectId: "prj_1" }, own];
    
    const { store, connect } = await startFresh();
    
    await connect();
    await vi.waitFor(() => expect(store.getState().activeThreadId).toBe("thr_1"));
  });

  it("leaves the project of the next thread alone when a room opens", async () => {
    daemon.answers["threads.list"] = () => [own, room];
    
    const { store, connect } = await startFresh();
    
    await connect();
    await vi.waitFor(() => expect(store.getState().activeThreadId).toBe("thr_1"));
    
    store.openDen();
    expect(store.getState()).toMatchObject({ den: true, activeThreadId: null });
    await store.selectThread("thr_b");
    expect(store.getState()).toMatchObject({ den: false, activeThreadId: "thr_b", activeProjectId: "prj_1" });
    store.openDen();
    store.startNewThread();
    expect(store.getState()).toMatchObject({ den: false, activeThreadId: null, activeProjectId: "prj_1" });
  });

  it("keeps the model picked for a Baku out of the next thread", async () => {
    daemon.answers["threads.list"] = () => [own, room];
    daemon.answers["threads.update"] = (patch) => ({ ...room, ...patch });
    
    const { store, connect } = await startFresh();
    
    await connect();
    await vi.waitFor(() => expect(store.getState().threads).toHaveLength(2));
    
    const before = store.getState().draft;
    
    await store.selectThread("thr_b");
    await store.setSelection({ providerId: "codex", model: "gpt" });
    await store.setEffort("low");
    
    expect(store.getState().draft).toMatchObject({ providerId: before.providerId, model: before.model, effort: before.effort });
  });
});

describe("Sidebar", () => {
  const thread = (id: string, more: Partial<Thread> = {}) => ({ id, projectId: "prj_1", title: id, status: "idle", archivedAt: null, parentThreadId: null, bakuId: null, updatedAt: 1, ...more }) as Thread;

  /** A daemon that archives and reopens like the real one, which tells it in its answer. */
  async function withThreads(...threads: Thread[]) {
    daemon.answers["threads.list"] = () => threads;
    
    const settled: unknown[] = [];
    
    daemon.answers["threads.settle"] = (p) => {
      settled.push(p.threadId);
      return { ...threads.find((t) => t.id === p.threadId)!, archivedAt: 5 };
    };
    
    daemon.answers["threads.update"] = (p) => threads.find((t) => t.id === p.threadId);
    
    const { store, connect } = await startFresh();
    
    await connect();
    await vi.waitFor(() => expect(store.getState().activeThreadId).toBe(threads[0]!.id));
    
    const archive = await import("./archive.ts");
    const archived = () => store.getState().threads.flatMap((t) => (t.archivedAt ? [t.id] : []));
    
    return { store, archive, settled, archived };
  }

  it("opens the latest thread at startup, whatever its project, and keeps that project for the next one", async () => {
    const { store } = await withThreads(thread("thr_far", { projectId: "prj_2" }), thread("thr_1"));
    
    store.startNewThread();
    expect(store.getState()).toMatchObject({ activeThreadId: null, activeProjectId: "prj_2" });
  });

  it("archives a thread with the ones it started, and puts it all back", async () => {
    const { store, archive, settled, archived } = await withThreads(thread("root"), thread("sub", { parentThreadId: "root" }), thread("other"));
    
    await archive.archiveThread(store.getState().threads[0]!);
    expect(settled).toEqual(["sub", "root"]);
    expect(archived()).toEqual(["root", "sub"]);
    // Its place is empty: the new thread screen, still in its project.
    expect(store.getState()).toMatchObject({ activeThreadId: null, activeProjectId: "prj_1", justArchived: { title: "root" } });
    await archive.undoArchive();
    expect(archived()).toEqual([]);
    expect(store.getState()).toMatchObject({ activeThreadId: "root", justArchived: null });
  });

  it("goes back to the thread that started the archived one, and leaves another screen alone", async () => {
    const { store, archive } = await withThreads(thread("sub", { parentThreadId: "root" }), thread("root"), thread("other"));
    
    await archive.archiveThread(store.getState().threads[0]!);
    expect(store.getState().activeThreadId).toBe("root");
    
    await archive.archiveThread(store.getState().threads.find((t) => t.id === "other")!);
    await archive.undoArchive();
    expect(store.getState().activeThreadId).toBe("root");
  });

  it("stops an agent at work only when asked twice from the keyboard", async () => {
    const { store, archive, settled } = await withThreads(thread("root", { status: "running" }));
    
    vi.useFakeTimers({ toFake: ["Date"] });
    
    try {
      archive.archiveOnScreen();
      expect(store.getState().notice?.text).toContain("again");
      archive.archiveOnScreen();
      expect(settled).toEqual([]);
      vi.advanceTimersByTime(1000);
      archive.archiveOnScreen();
      await vi.waitFor(() => expect(settled).toEqual(["root"]));
      expect(store.getState().notice).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("closes the project picker with the thread it was opened for", async () => {
    const { store } = await withThreads(thread("root"));
    
    store.openProjectPicker("add");
    expect(store.getState()).toMatchObject({ activeThreadId: null, projectPicker: "add" });
    
    store.selectProject("prj_1");
    expect(store.getState().projectPicker).toBeNull();
  });
});
