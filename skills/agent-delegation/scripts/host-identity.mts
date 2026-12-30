// Shared by the host adapters and receipt store without loading either.
export function hostIdentity(env = process.env) {
  const tern = !!env.TERN_PANE && !env.HERDR_ENV && !env.HERDR_PANE_ID;
  return {
    tern, pane: env.HERDR_PANE_ID,
    socket: tern ? env.TERN_PANE_SOCKET : env.HERDR_SOCKET_PATH,
    retainedSocket: env.HERDR_SOCKET_PATH, // Only Herdr retains a launch by terminal ID.
  };
}

export function hookSource(agent: string, pane?: string) {
  if (pane?.startsWith('tern:')) return agent === 'pi' ? 'tern:pi' : undefined;
  return 'herdr:' + (agent === 'agy' ? 'antigravity_cli' : agent);
}
