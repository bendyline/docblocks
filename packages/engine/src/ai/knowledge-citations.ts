/**
 * `[n]` citations in AI drafts, as the app kit handles them: the model cites
 * reference passages by number, and inserted text either names each source in
 * a footnote or drops the markers.
 */
export {
  citationParts,
  citationsToFootnotes,
  isWorkspaceEvidence,
  noteLink,
  stripCitationMarkers,
} from '@bendyline/gezel-app-kit';
