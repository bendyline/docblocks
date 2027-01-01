/**
 * Workspace passages: the `knowledge://local/<catalog>/<path>#line=a-b`
 * citation grammar for the person's own notes, and the catalog id and name
 * their sources report.
 *
 * Gezel's app kit port, re-exported so `@bendyline/docblocks/host` keeps its
 * surface. Change it in the kit.
 */
export {
  WORKSPACE_KNOWLEDGE_CATALOG_ID,
  WORKSPACE_KNOWLEDGE_NAME,
  parseWorkspacePassageUri,
  withWorkspaceCatalogId,
  workspacePassageUri,
} from '@bendyline/gezel-app-kit';
export type { WorkspacePassageReference } from '@bendyline/gezel-app-kit';
