import type { ReactNode } from 'react';

import { WorkspaceLinksContext, type WorkspaceLinks } from './workspace-links';

/** Gives the shell inside it its own account links (see `workspace-links.ts`). */
export function WorkspaceLinksProvider({
  links,
  children,
}: {
  links: WorkspaceLinks;
  children: ReactNode;
}) {
  return <WorkspaceLinksContext.Provider value={links}>{children}</WorkspaceLinksContext.Provider>;
}
