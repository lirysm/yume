import { useEffect, useState, useSyncExternalStore } from "react";
import type { Artifact, DaemonEvent } from "@yume/protocol";
import { unknownMethod } from "../lib/daemon-client.ts";
import { call, getState, onDaemonEvent, openScreen, openTool, selectThread, useApp } from "./store.ts";

/** Pages, drawings and documents the agents made. Their contents are read when they show. */
export interface ArtifactData {
  /** Those of every thread, latest change first. Null until the list is read. */
  artifacts: Artifact[] | null;
  /** What the panel shows in each thread, the latest artifact by default. */
  shown: Record<string, Shown | undefined>;
  /** The panel covers the whole window. */
  full: boolean;
}

interface Shown {
  artifactId: string;
  /** Older version the user looks at; null: the latest, and the next ones as they come. */
  version: number | null;
}

let data: ArtifactData = { artifacts: null, shown: {}, full: false };
const listeners = new Set<() => void>();

function set(patch: Partial<ArtifactData>) {
  data = { ...data, ...patch };
  for (const l of listeners) l();
}

export function useArtifacts<T>(selector: (d: ArtifactData) => T): T {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => selector(data),
  );
}

export const getArtifacts = () => data;

/** Threads whose artifacts were on screen: from then on, the panel only opens when asked. */
const seen = new Set<string>();

/** Follows the connection. Mounted once, by the app. */
export function useArtifactSync() {
  const open = useApp((s) => s.connection.state === "open");
  const url = useApp((s) => s.target?.url);
  const inFront = useApp((s) => (s.panels.tools && s.tool === "artifacts" ? s.activeThreadId : null));
  
  useEffect(() => () => set({ artifacts: null, shown: {} }), [url]);
  
  useEffect(() => {
    if (open) void loadArtifacts();
  }, [open, url]);
  useEffect(() => {
    if (inFront) seen.add(inFront);
  }, [inFront]);
}

const RETRY_MS = 3000;
let retry: ReturnType<typeof setTimeout> | undefined;

/** A list that cannot be read is not an empty one: what is known stays, and it is asked for again. */
export async function loadArtifacts() {
  clearTimeout(retry);
  try {
    set({ artifacts: await call("artifacts.list", {}) });
  } catch (err) {
    // An older service has none.
    if (unknownMethod(err)) set({ artifacts: [] });
    // Without a connection, the next one reads it.
    else if (getState().connection.state === "open") retry = setTimeout(() => void loadArtifacts(), RETRY_MS);
  }
}

onDaemonEvent((e: DaemonEvent) => {
  switch (e.type) {
    case "artifact.updated": {
      if (!data.artifacts) return;
      
      const isNew = !data.artifacts.some((a) => a.id === e.artifact.id);
      const others = data.artifacts.filter((a) => a.id !== e.artifact.id);
      
      set({ artifacts: [e.artifact, ...others].sort((a, b) => b.updatedAt - a.updatedAt) });
      
      if (isNew) present(e.artifact);
      return;
    }
    case "artifact.deleted":
      return set({ artifacts: data.artifacts?.filter((a) => a.id !== e.artifactId) ?? null });
    // They go with their thread, without an event of their own.
    case "thread.deleted":
      return set({ artifacts: data.artifacts?.filter((a) => a.threadId !== e.threadId) ?? null });
    case "project.deleted":
      void loadArtifacts();
      return;
    default:
  }
});

/** In a narrower window, the panel would leave no room to the conversation: the card is enough. */
const ROOM_FOR_BOTH = 1024;

/** The agent just made one in the thread on screen: the panel opens by itself, once per thread. */
function present({ id, threadId }: Artifact) {
  const s = getState();
  
  if (s.activeThreadId !== threadId) return;
  
  const inFront = s.panels.tools && s.tool === "artifacts";
  // An older version on screen was chosen: it stays.
  if (inFront ? data.shown[threadId]?.version != null : seen.has(threadId) || window.innerWidth < ROOM_FOR_BOTH) return;
  
  showArtifact(threadId, id);
}

/** Opens an artifact in the tools panel, beside the thread that made it. */
export function showArtifact(threadId: string, artifactId: string, version: number | null = null) {
  set({ shown: { ...data.shown, [threadId]: { artifactId, version } } });
  
  if (getState().activeThreadId !== threadId) void selectThread(threadId);
  
  openTool("artifacts", false);
}

export function setFull(full: boolean) {
  set({ full });
}

/** Opens the list of the artifacts of every thread. */
export function openArtifacts() {
  setFull(false);
  openScreen("artifacts");
}

export async function restoreVersion(artifact: Artifact, version: number) {
  await call("artifacts.restore", { artifactId: artifact.id, version });
  set({ shown: { ...data.shown, [artifact.threadId]: { artifactId: artifact.id, version: null } } });
}

interface Content {
  version: number;
  text: string;
}

/** Contents already read: a version never changes. */
const contents = new Map<string, Promise<Content>>();
const CONTENTS_KEPT = 20;

export function readContent(artifactId: string, version: number): Promise<Content> {
  const key = `${artifactId}:${version}`;
  const known = contents.get(key);
  
  if (known) return known;
  
  const read = call("artifacts.get", { artifactId, version }, 60_000).then(({ version: v }) => ({ version, text: v.content }));
  
  read.catch(() => contents.delete(key));
  contents.set(key, read);
  
  if (contents.size > CONTENTS_KEPT) contents.delete(contents.keys().next().value!);
  
  return read;
}

/** Content of a version, or why it cannot be read. Both are null while it loads: never those of another version. */
export function useContent(artifactId: string, version: number): { content: Content | null; error: string | null; retry: () => void } {
  const connected = useApp((s) => s.connection.state === "open");
  const [read, setRead] = useState<{ key: string; content: Content | null; error: string | null } | null>(null);
  const [attempts, setAttempts] = useState(0);
  const key = `${artifactId}:${version}`;
  
  useEffect(() => {
    let live = true;
    readContent(artifactId, version).then(
      (content) => live && setRead({ key, content, error: null }),
      (err: unknown) => live && setRead({ key, content: null, error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      live = false;
    };
  }, [key, connected, attempts]);
  const { content, error } = read?.key === key ? read : { content: null, error: null };
  
  return { content, error, retry: () => setAttempts((n) => n + 1) };
}
