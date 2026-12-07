import { migration0001, type Migration } from './0001_initial.js';

export const migrations: readonly Migration[] = [migration0001];
export type { Migration };
