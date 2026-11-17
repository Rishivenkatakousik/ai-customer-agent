import { beforeEach, describe, expect, it } from 'vitest';
import { api, createProduct, resetDb } from './helpers.js';

beforeEach(resetDb);

describe('products', () => {
  it('lists, searches and paginates the catalogue without a session', async () => {
    await createProduct({ name: 'Blue Kettle' });
    await createProduct({ name: 'Red Kettle' });
    await createProduct({ name: 'Desk Lamp' });

    const all = await api().get('/api/products');
    expect(all.status).toBe(200);
    expect(all.body.pagination).toMatchObject({ total: 3, page: 1, totalPages: 1 });

    const kettles = await api().get('/api/products?search=kettle');
    expect(kettles.body.data.map((p: { name: string }) => p.name)).toEqual(['Blue Kettle', 'Red Kettle']);

    const paged = await api().get('/api/products?limit=2&page=2');
    expect(paged.body.data).toHaveLength(1);
    expect(paged.body.pagination).toMatchObject({ total: 3, page: 2, totalPages: 2 });

    expect((await api().get('/api/products?limit=1000')).status).toBe(400);
  });

  it('matches products by any word and ranks those matching more words first', async () => {
    await createProduct({ name: 'Lumen 27" 4K Monitor' });
    await createProduct({ name: 'Lumen 34" Ultrawide Monitor' });
    await createProduct({ name: 'KeyFlow Mechanical Keyboard' });

    const monitor = await api().get(`/api/products?search=${encodeURIComponent('Lumen 27 inch 4K monitor')}`);
    expect(monitor.body.data.map((p: { name: string }) => p.name)).toEqual(['Lumen 27" 4K Monitor', 'Lumen 34" Ultrawide Monitor']);

    const keyboard = await api().get('/api/products?search=KeyFlow%20keyboard%20bluetooth');
    expect(keyboard.body.data.map((p: { name: string }) => p.name)).toEqual(['KeyFlow Mechanical Keyboard']);

    expect((await api().get('/api/products?search=bicycle')).body.data).toEqual([]);
  });

  it('returns one product or a 404', async () => {
    const product = await createProduct({ name: 'Blue Kettle', price: 74.5 });
    expect((await api().get(`/api/products/${product.id}`)).body.data).toMatchObject({ name: 'Blue Kettle', price: 74.5 });
    expect((await api().get('/api/products/424242')).status).toBe(404);
  });

  it('answers unknown routes and malformed JSON with JSON errors', async () => {
    const unknown = await api().get('/api/nope');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('NOT_FOUND');

    const malformed = await api().post('/api/auth/login').set('Content-Type', 'application/json').send('{"email":');
    expect(malformed.status).toBe(400);
    expect(malformed.body.error.code).toBe('INVALID_JSON');
  });
});
