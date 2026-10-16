import type { RecordsRepository } from "../repositories/records-repository";
import { DatabaseRecordsRepository } from "../repositories/database-records-repository";

export const recordsRepository: RecordsRepository =
  new DatabaseRecordsRepository();
