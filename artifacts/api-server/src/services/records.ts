import type { RecordsRepository } from "../repositories/records-repository";
import { InMemoryRecordsRepository } from "../repositories/in-memory-records-repository";

// Replace this adapter with a database-backed RecordsRepository when persistence
// is introduced; the route handlers depend only on the repository contract.
export const recordsRepository: RecordsRepository =
  new InMemoryRecordsRepository();
