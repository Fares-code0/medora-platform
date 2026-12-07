import { createContext, useContext } from 'react';

/**
 * Where the shell's account links go, for an area that is not its role's
 * default workspace (#120).
 *
 * The avatar menu and the sidebar footer normally take their Settings and
 * profile destinations from `workspaceFor(role)`. An administrator's
 * workspace also depends on its scope: inside `/hospital-admin` those links
 * must stay in the hospital workspace rather than open the platform tier at
 * `/admin`, which the scope guard would only send back. The area provides
 * its own destinations (`WorkspaceLinksProvider`); with none the shell keeps
 * the role's.
 */
export interface WorkspaceLinks {
  /** The Settings link in the avatar menu (the account's own preferences). */
  readonly settings: string;
  /** The sidebar footer's Settings link. */
  readonly sidebarSettings: string;
  /** The avatar menu's Profile entry; `null` hides it. */
  readonly profile: string | null;
}

export const WorkspaceLinksContext = createContext<WorkspaceLinks | null>(null);

/** The area's own account links, or `null` to use the role's workspace. */
export function useWorkspaceLinks(): WorkspaceLinks | null {
  return useContext(WorkspaceLinksContext);
}
