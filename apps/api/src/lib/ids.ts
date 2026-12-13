import { z } from 'zod';
import { parse } from './validate.js';

const idSchema = z.coerce.number().int().positive();
export const idParam = (v: unknown) => parse(idSchema, v);
