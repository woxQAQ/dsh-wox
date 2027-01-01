export interface TreeStatus {
  files: number;
  added: number;
  deleted: number;
  ahead?: number;
  behind?: number;
  branch: string;
  changes: { path: string; status: string; added: number; deleted: number }[];
  pr?: { url: string; number: number; title: string; state: string; body?: string };
  prError?: string;
}
