import { conflict } from './errors.js';

export type TransitionMap<S extends string> = Record<S, readonly S[]>;

export function assertTransition<S extends string>(map: TransitionMap<S>, from: S, to: S, what: string) {
  if (!map[from]?.includes(to)) {
    throw conflict('INVALID_TRANSITION', `Cannot move ${what} from ${from} to ${to}`, { from, to, allowed: map[from] ?? [] });
  }
}
