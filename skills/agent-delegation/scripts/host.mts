// Select one adapter for the whole invocation. A nested terminal must not
// override the outer Herdr identity used to authorize the caller.
import { herdrParent, herdrTerminal, readPane, resources as herdrResources } from './herdr.mts';
import { ternParent, ternTerminal, resources as ternResources } from './tern.mts';
import { hostIdentity } from './host-identity.mts';
import { resourceHelp } from './policy.mts';

export type { Job as NativeJob } from './native.mts';

const identity = hostIdentity();
export const host = identity.tern ? {
  parent: ternParent, readPane: ternParent, terminal: ternTerminal, resources: ternResources,
  reference: 'references/tern.md',
  help: () => resourceHelp(undefined, false) + '\nTern: Pi → Pi. For other workflows: tern COMMAND --help.',
  native: undefined,
} : {
  parent: herdrParent, readPane, terminal: herdrTerminal, resources: herdrResources,
  reference: 'references/herdr.md',
  help: async () => resourceHelp(identity.pane ? await herdrParent().catch(() => undefined) : undefined),
  native: () => import('./native.mts'),
};
