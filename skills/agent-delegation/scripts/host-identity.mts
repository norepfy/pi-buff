// Shared by the host adapters and receipt store without loading either.
export type HostKind = 'herdr' | 'tern';

export function hostIdentity(env = process.env): { host: HostKind; pane?: string; socket?: string } {
  const host: HostKind = !!env.TERN_PANE && !env.HERDR_ENV && !env.HERDR_PANE_ID ? 'tern' : 'herdr';
  return {
    host,
    pane: host === 'tern' ? env.TERN_PANE : env.HERDR_PANE_ID,
    socket: host === 'tern' ? env.TERN_PANE_SOCKET : env.HERDR_SOCKET_PATH,
  };
}

// Only an adapter can supply a resolver; a JSON pane cannot override it.
export const sourceFor = Symbol('sourceFor');

export function hookSource(agent: string, pane?: string) {
  if (pane?.startsWith('tern:')) return agent === 'pi' ? 'tern:pi' : undefined;
  return 'herdr:' + (agent === 'agy' ? 'antigravity_cli' : agent);
}
