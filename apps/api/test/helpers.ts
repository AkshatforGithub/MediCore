import request from 'supertest';
import { createApp } from '../src/http.js';
import { db } from '../src/db/client.js';
import { seed, nextWeekday } from '../src/db/seed.js';

export const app = createApp();

/** Seeded ids, see src/db/seed.ts */
export const U = { asha: 1, vikram: 2, neha: 3, ravi: 4, imran: 5, priya: 6, admin: 7, john: 8, sara: 9 } as const;
export const P = { john: 1, sara: 2, arjun: 3, meera: 4, kabir: 5, lina: 6 } as const;

export const as = (userId: number) => ({
  get: (url: string) => request(app).get(url).set('x-user-id', String(userId)),
  post: (url: string) => request(app).post(url).set('x-user-id', String(userId)),
  put: (url: string) => request(app).put(url).set('x-user-id', String(userId)),
  patch: (url: string) => request(app).patch(url).set('x-user-id', String(userId)),
});

export async function reset() {
  await seed(db);
}

export { db, nextWeekday };
