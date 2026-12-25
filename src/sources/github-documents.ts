import type { DocumentComment, Gql, SourceDocuments } from '../types.js';
import { ADD_DOCUMENT, EDIT_DOCUMENT } from './github-mutations.js';
import type { GhItemNode } from './github-queries.js';

// A task's documents as comments on its issue (#1262). Both transports pass GitHub's own sentence on, and it is all that tells a deleted comment apart

const GONE = /Could not resolve to a node/;
type CommentNode = { id?: string; url?: string } | null;
interface AddedData { addComment?: { commentEdge?: { node?: CommentNode } | null } | null }
interface EditedData { updateIssueComment?: { issueComment?: CommentNode } | null }

function commentAt(node: CommentNode | undefined): DocumentComment {
  if (!node?.id || !node.url) throw new Error('GitHub answered no comment');
  return { id: node.id, url: node.url };
}

/** `contentOf`: what the source's listing holds of an item. A draft or a pull request has no issue to comment on, so it rejects. */
export function githubDocuments(gql: Gql, contentOf: (itemId: string) => Promise<GhItemNode['content'] | undefined>): SourceDocuments {
  return {
    async create(itemId, body) {
      const content = await contentOf(itemId);
      if (content?.__typename !== 'Issue' || !content.id) throw new Error('a document\'s comment needs an issue');
      return commentAt(((await gql(ADD_DOCUMENT, { id: content.id, body })) as AddedData).addComment?.commentEdge?.node);
    },
    async edit(_itemId, commentId, body) {
      try {
        return commentAt(((await gql(EDIT_DOCUMENT, { id: commentId, body })) as EditedData).updateIssueComment?.issueComment);
      } catch (err) {
        if (err instanceof Error && GONE.test(err.message)) return undefined;
        throw err;
      }
    },
  };
}
