import { apiRequest } from "./transport";

export async function exportServerEntity(entity: string): Promise<any[]> {
  const res = await apiRequest<{ data?: any[]; rows?: any[] } | any[]>({
    method: "GET",
    path: `/api/data-exchange/export/${encodeURIComponent(entity)}`,
  });
  const body = res.body;
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.rows)) return body.rows;
  if (Array.isArray(body?.data)) return body.data;
  return [];
}

export async function fetchServerImportHistory(): Promise<any[]> {
  const res = await apiRequest<{ data?: any[]; history?: any[] } | any[]>({
    method: "GET",
    path: "/api/data-exchange/history",
  });
  const body = res.body;
  if (Array.isArray(body)) return body;
  if (Array.isArray(body?.history)) return body.history;
  if (Array.isArray(body?.data)) return body.data;
  return [];
}
