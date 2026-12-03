// Lightweight terminal output pub/sub so active XtermCanvas instances stream live writes
export type TerminalListener = (agentId: string, chunk: string) => void;

const terminalListeners = new Set<TerminalListener>();

export function subscribeTerminalOutput(listener: TerminalListener): () => void {
  terminalListeners.add(listener);
  return () => terminalListeners.delete(listener);
}

export function emitTerminalOutput(agentId: string, chunk: string): void {
  for (const listener of terminalListeners) {
    listener(agentId, chunk);
  }
}
