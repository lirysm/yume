import type { Comparison, Thread } from "@yume/protocol";
import { getT } from "../i18n/index.ts";
import { contendersOf } from "../lib/compare.ts";
import { confirmStep, type Armed } from "../lib/context-menu.ts";
import { kbd } from "../lib/kbd.ts";
import { familyOf, isAtWork } from "../lib/sidebar.ts";
import { archiveContenders } from "./compare.ts";
import { attempt, dismissNotice, getState, reopenThread, selectComparison, selectThread, set, settleThread, showNotice, startNewThread, type JustArchived } from "./store.ts";

/** How long the last archive can be taken back in one click. */
const UNDO_MS = 8000;

/** What leaves the list with a thread: itself and the threads it started. */
export const archivedWith = (thread: Thread) => familyOf(getState().threads.filter((t) => !t.archivedAt), thread);

let undoTimer: ReturnType<typeof setTimeout> | undefined;

function offerUndo(justArchived: JustArchived) {
  clearTimeout(undoTimer);
  set({ justArchived });
  undoTimer = setTimeout(() => set({ justArchived: null }), UNDO_MS);
}

/** Archives a thread with the ones it started. `removeWorktree`: its own goes too, which has no one-click way back. */
export async function archiveThread(thread: Thread, removeWorktree = false) {
  const family = archivedWith(thread);
  // The sub-threads first: without their parent they would jump to the top level for an instant.
  await Promise.all(family.slice(1).map((t) => settleThread(t.id, false)));
  await settleThread(thread.id, removeWorktree);
  
  const { activeThreadId, threads, comparisons } = getState();
  const open = family.find((t) => t.id === activeThreadId);
  
  if (!removeWorktree) offerUndo({ title: thread.title, threadIds: family.map((t) => t.id), open: open ? { threadId: open.id } : null });
  
  if (!open) return;
  // Its place is empty: back to where it came from, else to a new thread in the same project.
  const parent = threads.find((t) => t.id === thread.parentThreadId && !t.archivedAt);
  const comparison = comparisons.find((c) => c.threadIds.includes(thread.id));
  
  if (parent) await selectThread(parent.id);
  else if (comparison) await selectComparison(comparison.id);
  else startNewThread();
}

/** Archives the contenders of a comparison still open. */
export async function archiveComparison(comparison: Comparison) {
  const threadIds = contendersOf(comparison, getState().threads).flatMap((t) => (t.archivedAt ? [] : [t.id]));
  
  await archiveContenders(comparison.id, threadIds, false);
  
  const { activeComparisonId, activeThreadId } = getState();
  const open = activeComparisonId === comparison.id ? { comparisonId: comparison.id } : threadIds.includes(activeThreadId ?? "") ? { threadId: activeThreadId! } : null;
  
  offerUndo({ title: comparison.title, threadIds, open });
  
  if (open) startNewThread();
}

/** Puts back what was just archived, on screen too when it was there and nothing took its place. */
export async function undoArchive() {
  const last = getState().justArchived;
  
  if (!last) return;
  
  set({ justArchived: null });
  // One after the other, as git locks the repository while a worktree comes back.
  for (const id of last.threadIds) await reopenThread(id);
  
  const { activeThreadId, activeComparisonId, den } = getState();
  
  if (!last.open || activeThreadId || activeComparisonId || den) return;
  
  await ("threadId" in last.open ? selectThread(last.open.threadId) : selectComparison(last.open.comparisonId));
}

/** How long the shortcut waits to be pressed again, as long as its notice shows. */
const ARMED_MS = 6000;
let armed: Armed = null;

/** Archives what is on screen, from the keyboard. An agent at work is only stopped the second time. */
export function archiveOnScreen() {
  const { threads, comparisons, activeThreadId, activeComparisonId } = getState();
  const thread = threads.find((t) => t.id === activeThreadId && !t.archivedAt && !t.bakuId);
  const comparison = comparisons.find((c) => c.id === activeComparisonId);
  const leaving = thread ? archivedWith(thread) : comparison ? contendersOf(comparison, threads).filter((t) => !t.archivedAt) : [];
  const id = leaving[0]?.id;
  
  if (!id) return;
  
  if (leaving.some(isAtWork)) {
    const now = Date.now();
    const step = confirmStep(armed && now - armed.at < ARMED_MS ? armed : null, id, now);
    if (step === "arm") {
      armed = { id, at: now };
      showNotice(getT().archive.again(kbd("Mod+Shift+A")));
    }
    
    if (step !== "run") return;
    armed = null;
    dismissNotice();
  }
  attempt(thread ? archiveThread(thread) : archiveComparison(comparison!));
}
