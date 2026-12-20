/**
 * Articles from the person's knowledge catalogs that an Ask turn may read, as
 * the app kit offers them: the top articles listed in the turn's context,
 * `read_reference` to open one a page at a time, numbered as a source like a
 * note, and `search_references` to list articles on another subject.
 */
export {
  READ_REFERENCE_TOOL,
  SEARCH_REFERENCES_TOOL,
  articleListBlock,
  createReferenceRunner,
  type ReferenceRunner as AskReferenceRunner,
  type TurnReferences as AskReferences,
} from '@bendyline/gezel-app-kit';
