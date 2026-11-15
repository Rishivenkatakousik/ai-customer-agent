import { Router } from 'express';
import * as productService from '../services/product.service.js';
import { paginated } from '../utils/http.js';
import { parse } from '../utils/validate.js';
import { idParams } from '../validators/common.js';
import { listProductsQuery } from '../validators/products.js';

/** The catalogue is public: no session needed to browse it. */
export const productsRouter = Router();

productsRouter.get('/', async (req, res) => {
  const query = parse(listProductsQuery, req.query);
  res.json(paginated(await productService.listProducts(query), query));
});

productsRouter.get('/:id', async (req, res) => {
  const { id } = parse(idParams, req.params);
  res.json({ data: await productService.getProduct(id) });
});
