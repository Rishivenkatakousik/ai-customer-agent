import { and, asc, eq, ilike, or } from 'drizzle-orm';
import { db } from '../db/index.js';
import { products, type Product } from '../db/schema.js';
import { NotFoundError } from '../utils/errors.js';
import { escapeLike, offsetOf, type Page } from '../utils/http.js';
import type { ListProductsQuery } from '../validators/products.js';

export async function listProducts(query: ListProductsQuery): Promise<Page<Product>> {
  const pattern = query.search ? `%${escapeLike(query.search)}%` : undefined;
  const where = and(
    pattern ? or(ilike(products.name, pattern), ilike(products.description, pattern)) : undefined,
    query.category ? eq(products.category, query.category) : undefined,
  );

  const [items, total] = await Promise.all([
    db.select().from(products).where(where).orderBy(asc(products.name)).limit(query.limit).offset(offsetOf(query)),
    db.$count(products, where),
  ]);
  return { items, total };
}

export async function getProduct(productId: number): Promise<Product> {
  const [product] = await db.select().from(products).where(eq(products.id, productId));
  if (!product) throw new NotFoundError('Product');
  return product;
}
