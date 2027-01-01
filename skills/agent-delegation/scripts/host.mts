// Thin host adapter boundary. Select one adapter for the whole invocation so a
// nested terminal never overrides the outer host identity used to bind the caller.
import { herdrHost } from './herdr.mts';
import { ternHost } from './tern.mts';
import { hostIdentity, type sourceFor, type hookSource } from './host-identity.mts';
import type { PiTerminal } from './pi-task.mts';

export type { Job as NativeJob } from './native.mts';

export type HostSession = { agent: string; kind: string; source: string; value: string };
export type HostPane = {
  [sourceFor]?: typeof hookSource;
  pane_id: string;
  terminal_id?: string;
  tab_id?: string;
  workspace_id?: string;
  agent?: string;
  agent_session?: HostSession;
};
export type PaneState = HostPane & { cwd: string; focused?: boolean };
export type NativeAgent = HostPane & { agent: string; agent_status: string; cwd: string };
export type PaneProcessInfo = {
  pane_id?: string;
  shell_pid: number;
  foreground_process_group_id: number;
  foreground_processes: { name: string; pid: number; argv?: string[] }[];
};
export type OpenedTab = { pane: string; tab: string; shell: number; terminal?: string };
export type FocusWatcher = {
  visit(pane: string): void;
  check(pane: string): void;
  stop(): void;
};

export type NativeHost = {
  readPane(id: string): Promise<HostPane>;
  getPane(pane: string, timeoutMs?: number): Promise<PaneState>;
  processInfo(pane: string, timeoutMs?: number): Promise<PaneProcessInfo>;
  getAgent(pane: string, timeoutMs?: number): Promise<NativeAgent>;
  listAgents(timeoutMs?: number): Promise<NativeAgent[]>;
  listPanes(timeoutMs?: number): Promise<{ pane_id: string }[]>;
  watchFocus(onVisit?: (pane: string) => void): Promise<FocusWatcher>;
  openTab(parent: HostPane, title: string, focus?: FocusWatcher, cwd?: string): Promise<OpenedTab>;
  reportAgent(pane: string, kind: string): Promise<void>;
  launchProcess(pane: string, argv: string[], beforeSend: () => Promise<void>, policy?: string): Promise<number>;
  promptAgent(pane: string, task: string, timeoutMs?: number): Promise<void>;
  closePane(pane: string, timeoutMs?: number): Promise<void>;
  isTransientError(error: unknown): boolean;
  usesDefaultLocalConfig(): boolean;
};

export type HostAdapter = {
  readonly name: string;
  readonly reference: string;
  readonly supportedTargets: ReadonlySet<string>;
  parent(): Promise<HostPane>;
  readPane(id: string): Promise<HostPane>;
  terminal: PiTerminal;
  resources(workspace: string): Promise<Map<string, { terminal?: string; state: string }>>;
  help(): string;
  native?: NativeHost;
};

export function selectHost(env = process.env): HostAdapter {
  return hostIdentity(env).host === 'tern' ? ternHost : herdrHost;
}

export const host: HostAdapter = selectHost();
