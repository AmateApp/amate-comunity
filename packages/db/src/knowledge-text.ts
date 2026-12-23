import { sql, type SQL } from 'drizzle-orm';

/**
 * Accent folding shared by the keyword index and the query, so "decision"
 * finds "decisión". `translate` is core PostgreSQL: no extension is needed.
 */
export const KNOWLEDGE_FOLD_FROM = 'áàâäãåéèêëíìîïóòôöõúùûüñçý';
export const KNOWLEDGE_FOLD_TO = 'aaaaaaeeeeiiiiooooouuuuncy';
/** Searchable text of a chunk: its heading path and content, lower-cased and folded. Must match the index expression exactly. */
export const knowledgeSearchVector = (headingPath: SQL, content: SQL): SQL =>
  sql`to_tsvector('simple', translate(lower(${headingPath} || ' ' || ${content}), ${sql.raw(`'${KNOWLEDGE_FOLD_FROM}'`)}, ${sql.raw(`'${KNOWLEDGE_FOLD_TO}'`)}))`;
