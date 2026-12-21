import type { Gql, SourceDocuments } from '../types.js';
import { ADD_DOCUMENT, EDIT_DOCUMENT } from './github-mutations.js';
import type { GhItemNode } from './github-queries.js';

// A task's documents as comments on its issue (#1262). Both transports pass GitHub's own sentence on, and it is all that tells a deleted comment apart

const GONE = /Could not resolve to a node/;
interface AddedData { addComment?: { commentEdge?: { node?: { id?: string } | null } | null } | null }

/** `contentOf`: what the source's listing holds of an item. A draft or a pull request has no issue to comment on, so it rejects. */
export function githubDocuments(gql: Gql, contentOf: (itemId: string) => Promise<GhItemNode['content'] | undefined>): SourceDocuments {
  return {
    async create(itemId, body) {
      const content = await contentOf(itemId);
      if (content?.__typename !== 'Issue' || !content.id) throw new Error('a document\'s comment needs an issue');
      const id = ((await gql(ADD_DOCUMENT, { id: content.id, body })) as AddedData).addComment?.commentEdge?.node?.id;
      if (!id) throw new Error('GitHub made no comment');
      return id;
    },
    async edit(_itemId, commentId, body) {
      try {
        await gql(EDIT_DOCUMENT, { id: commentId, body });
        return true;
      } catch (err) {
        if (err instanceof Error && GONE.test(err.message)) return false;
        throw err;
      }
    },
  };
}
