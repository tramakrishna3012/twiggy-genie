import type { CommerceConfig } from './config.js';
import type { DB } from './db/connection.js';
import type { EventBus } from './services/simulator.js';

/** Dependencies every service function receives. `clock` is injectable so tests can control time. */
export interface ServiceContext {
  db: DB;
  config: CommerceConfig;
  clock: () => number;
  bus: EventBus;
}
