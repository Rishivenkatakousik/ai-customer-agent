import { and, asc, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/index.js';
import { products, type Product } from '../db/schema.js';
import { NotFoundError } from '../utils/errors.js';
import { escapeLike, offsetOf, type Page } from '../utils/http.js';
import type { ListProductsQuery } from '../validators/products.js';

/** Words too common to tell products apart. */
const STOPWORDS = new Set(['the', 'and', 'for', 'with', 'inch', 'does', 'have', 'what', 'how', 'much', 'price', 'cost']);

/** Distinct search words of 2+ characters, e.g. 'Lumen 27" 4K monitor' -> lumen, 27, 4k, monitor. */
export function searchTerms(search: string): string[] {
  const words = search.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((word) => word.length >= 2 && !STOPWORDS.has(word)))].slice(0, 8);
}

/**
 * Catalogue search. A product matches if any search word appears in its name or
 * description; products matching more words (and name matches) come first. So
 * "Lumen 27 inch 4K monitor" finds 'Lumen 27" 4K Monitor' although the exact
 * phrase appears nowhere.
 */
export async function listProducts(query: ListProductsQuery): Promise<Page<Product>> {
  const terms = query.search ? searchTerms(query.search) : [];
  const matchers = terms.map((term) => {
    const pattern = `%${escapeLike(term)}%`;
    return { any: or(ilike(products.name, pattern), ilike(products.description, pattern))!, inName: ilike(products.name, pattern) };
  });
  const where = and(
    matchers.length ? or(...matchers.map((m) => m.any)) : undefined,
    query.category ? eq(products.category, query.category) : undefined,
  );

  const score = (parts: SQL[]) => sql<number>`(${sql.join(parts.map((part) => sql`(case when ${part} then 1 else 0 end)`), sql` + `)})`;
  const ordering = matchers.length
    ? [desc(score(matchers.map((m) => m.any))), desc(score(matchers.map((m) => m.inName))), asc(products.name)]
    : [asc(products.name)];

  const [items, total] = await Promise.all([
    db.select().from(products).where(where).orderBy(...ordering).limit(query.limit).offset(offsetOf(query)),
    db.$count(products, where),
  ]);
  return { items, total };
}

export async function getProduct(productId: number): Promise<Product> {
  const [product] = await db.select().from(products).where(eq(products.id, productId));
  if (!product) throw new NotFoundError('Product');
  return product;
}
