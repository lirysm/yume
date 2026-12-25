import { titleFrom } from "@yume/protocol";
import { getT } from "../i18n/index.ts";
import { startingLineup, type Contender } from "../lib/compare.ts";
import { call, deleteThread, getState, readJson, reopenThread, returnToDraft, selectComparison, send, set, showNotice, writeJson, type ComposerDraft, type DraftSender } from "./store.ts";

/** Agents of the last comparison, offered again for the next one. */
const LINEUP_KEY = "yume.lineup";

/** The next message goes to several agents side by side, starting from the last ones compared. */
export function startLineup() {
  const { providers, draft } = getState();
  const first = { providerId: draft.providerId, model: draft.model, effort: draft.effort };
  
  set({ lineup: startingLineup(providers, first, readJson<Contender[]>(LINEUP_KEY, [])) });
}

/** Null: back to a single thread. */
export function setLineup(lineup: Contender[] | null) {
  if (lineup) writeJson(LINEUP_KEY, lineup);
  
  set({ lineup });
}

/** Starts one thread per agent of the lineup with the same message, and shows them side by side unless the user went elsewhere meanwhile. */
export const sendToLineup: DraftSender = async ({ text, files, design }, _delivery, onPhase) => {
  const { activeProjectId, draft, lineup } = getState();
  
  onPhase("worktree");
  
  const comparison = await call(
    "compare.start",
    {
      projectId: activeProjectId!,
      title: titleFrom(text) ?? files[0]!.name,
      text,
      design,
      attachments: files.map(({ name, mime, dataBase64 }) => ({ name, mime, dataBase64 })),
      mode: draft.mode,
      contenders: lineup!,
    },
    // A large repository takes a while to check out, once per agent.
    300_000,
  );
  set({ lineup: null });
  
  const now = getState();
  
  if (!now.activeThreadId && !now.activeComparisonId && !now.den && now.activeProjectId === activeProjectId) void selectComparison(comparison.id);
};

/** The same follow-up to every contender still open. One that did not get it keeps it as a draft in its own thread. */
export async function sendToAll(threadIds: string[], message: ComposerDraft, delivery: "auto" | "steer") {
  const missed: string[] = [];
  let reason: unknown;
  
  await Promise.all(
    threadIds.map((id) =>
      send(id, message, delivery).catch((err: unknown) => {
        missed.push(id);
        reason = err;
      }),
    ),
  );
  if (!missed.length) return;
  if (missed.length === threadIds.length) throw reason;
  
  // The previews go away with the message that was sent.
  const files = message.files.map(({ previewUrl: _, ...file }) => file);
  
  for (const id of missed) returnToDraft(id, { ...message, files });
  
  showNotice(getT().compare.missed(missed.length, reason instanceof Error ? reason.message : String(reason)));
}

/** Stops every contender still at work. */
export async function stopComparison(comparisonId: string) {
  const { comparisons, threads } = getState();
  const ids = comparisons.find((c) => c.id === comparisonId)?.threadIds ?? [];
  const running = threads.filter((t) => ids.includes(t.id) && t.status === "running");
  
  await Promise.all(running.map((t) => call("threads.interrupt", { threadId: t.id })));
}

export function renameComparison(comparisonId: string, title: string) {
  return call("compare.rename", { comparisonId, title });
}

/** Merges a contender into the base branch; `message` commits what is still pending. */
export function keepContender(comparisonId: string, threadId: string, message: string) {
  return call("compare.keep", { comparisonId, threadId, message }, 150_000);
}

/** Archives contenders. When a worktree has to stay, the comparison opens to say which one and why. */
export async function archiveContenders(comparisonId: string, threadIds: string[], removeWorktrees: boolean) {
  const { left } = await call("compare.settle", { comparisonId, threadIds, removeWorktrees }, 150_000);
  
  set({ worktreesLeft: left });
  
  if (left.length) void selectComparison(comparisonId);
}

/** One after the other: git locks the repository while a removed worktree comes back. */
export async function reopenContenders(threadIds: string[]) {
  for (const id of threadIds) await reopenThread(id);
}

/** Deletes every contender's thread; the comparison goes with them. */
export async function deleteComparison(threadIds: string[]) {
  const { activeComparisonId, comparisons } = getState();
  // Left first: otherwise the last contender would open for an instant before it goes too.
  if (comparisons.find((c) => c.id === activeComparisonId)?.threadIds.includes(threadIds[0]!)) set({ activeComparisonId: null });
  
  for (const id of threadIds) await deleteThread(id);
}
