export function jotDraftKey(workspaceId: string) {
  return 'docblocks.quick-jot.v1.' + workspaceId;
}

export function forgetJotDraft(workspaceId: string) {
  try {
    localStorage.removeItem(jotDraftKey(workspaceId));
  } catch {
    // Private browsing may disable local storage.
  }
}

// The parent keys this component by workspace. Never overwrite another tab's newer draft.
export function readDraft(key: string | null) {
  try {
    return key ? (localStorage.getItem(key) ?? '') : '';
  } catch {
    return '';
  }
}
