import { normalizeReport, type NormalizedReport } from '../utils/normalizeDailyReport';
import { db } from '../config/firebase';

export type ReportDoc = NormalizedReport;

function dedupeAndSort(reports: NormalizedReport[]): NormalizedReport[] {
  const seen = new Map<string, NormalizedReport>();
  for (const r of reports) {
    if (!r.submissionDate) continue; // Keep even if farmId is missing, we'll resolve it dynamically
    const key = `${r.userId}_${r.submissionDate}_${r.flockId || 'noflock'}`;
    const existing = seen.get(key);
    if (!existing) {
      seen.set(key, r);
    } else {
      // Prioritize Version 2 (or higher) / latest canonical report
      if (
        (r.submissionVersion || 1) > (existing.submissionVersion || 1) ||
        ((r.submissionVersion || 1) === (existing.submissionVersion || 1) && r.createdAt > existing.createdAt)
      ) {
        seen.set(key, r);
      }
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.submissionDate.localeCompare(b.submissionDate));
}

export function isParentDoc(data: Record<string, unknown>): boolean {
  if (!data || typeof data !== 'object') return false;
  if (data.userId && data.lastSubmissionDate && !data.submissionDate) return true;
  if (
    data.lastSubmissionDate != null &&
    data.birdCount === undefined &&
    data.closingBirdCount === undefined &&
    data.openingBirdCount === undefined &&
    data.eggsProduced === undefined &&
    data.feedKg === undefined
  ) {
    return true;
  }
  return false;
}

// Firestore 'in' filters accept at most 30 values.
const IN_QUERY_LIMIT = 30;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * dailyLogs queries for the caller's scope. Firestore rules only allow non-admins to list
 * reports for farms they are assigned to, and rules cannot see client-side filtering, so
 * farm-scoped callers MUST filter by farmId in the query itself (an unscoped query is
 * rejected outright). Admins (farmIds undefined) query the whole collection group.
 */
function dailyLogsQueries(farmIds?: string[]): any[] {
  if (farmIds === undefined) return [db.collectionGroup('dailyLogs')];
  const unique = Array.from(new Set(farmIds.filter(Boolean)));
  return chunk(unique, IN_QUERY_LIMIT).map((ids) =>
    db.collectionGroup('dailyLogs').where('farmId', 'in', ids),
  );
}

function reportFromDoc(d: any): NormalizedReport | null {
  const data = d.data();
  if (isParentDoc(data)) return null;
  const pathStr = d.ref.path || '';
  const parts = pathStr.split('/');
  let userIdOverride: string | undefined;
  if (parts.length >= 4 && parts[parts.length - 3] === 'dailyReports') {
    userIdOverride = parts[parts.length - 2];
  }
  return normalizeReport(d.id, data, userIdOverride, pathStr);
}

async function fetchNewFormatReports(
  startDate: string,
  endDate: string,
  farmIds?: string[],
): Promise<NormalizedReport[]> {
  try {
    const queries = dailyLogsQueries(farmIds);
    if (queries.length === 0) return [];
    const snaps = await Promise.all(queries.map((q) => q.get()));
    const reports: NormalizedReport[] = [];
    const farmSet = farmIds ? new Set(farmIds) : null;
    snaps.forEach((snap: any) => snap.docs.forEach((d: any) => {
      const r = reportFromDoc(d);
      if (!r || !r.submissionDate || r.submissionDate < startDate || r.submissionDate > endDate) return;
      if (farmSet && !farmSet.has(r.farmId)) return;
      reports.push(r);
    }));
    return reports;
  } catch (err: any) {
    console.error('[reportDataService] dailyLogs query FAILED:', err.message || err);
    return [];
  }
}

async function fetchAllReportsMerged(
  startDate: string,
  endDate: string,
  farmIds?: string[],
): Promise<NormalizedReport[]> {
  const newReports = await fetchNewFormatReports(startDate, endDate, farmIds);
  return dedupeAndSort(newReports);
}

function subscribeToDailyLogs(
  farmIds: string[] | undefined,
  startDate: string,
  endDate: string,
  callback: (reports: NormalizedReport[]) => void,
  onError?: (error: Error) => void,
): () => void {
  const queries = dailyLogsQueries(farmIds);
  if (queries.length === 0) {
    callback([]);
    return () => {};
  }

  // Keyed by full document path: unique across users and across the per-chunk listeners.
  const allReports = new Map<string, NormalizedReport>();
  const farmSet = farmIds ? new Set(farmIds) : null;
  const emit = () => {
    const filtered = Array.from(allReports.values()).filter(
      (r) => r.submissionDate >= startDate && r.submissionDate <= endDate && (!farmSet || farmSet.has(r.farmId)),
    );
    callback(dedupeAndSort(filtered));
  };

  const unsubs: Array<() => void> = [];
  try {
    for (const q of queries) {
      unsubs.push(q.onSnapshot(
        (snap: any) => {
          for (const docChange of snap.docChanges()) {
            const key = docChange.doc.ref.path || '';
            if (docChange.type === 'removed') {
              allReports.delete(key);
              continue;
            }
            const report = reportFromDoc(docChange.doc);
            if (report && report.submissionDate) allReports.set(key, report);
          }
          emit();
        },
        (err: any) => {
          console.error('[reportDataService] dailyLogs listener error:', err.code || '', err.message || err);
          onError?.(err);
        },
      ));
    }
  } catch (err: any) {
    console.error('[reportDataService] dailyLogs listener creation error:', err);
    onError?.(err instanceof Error ? err : new Error(String(err)));
  }
  return () => unsubs.forEach((u) => u());
}

/** Admin only: every farm's reports. Non-admins must use the farm-scoped variants. */
export function subscribeToAllDailyReports(
  startDate: string,
  endDate: string,
  callback: (reports: NormalizedReport[]) => void,
  onError?: (error: Error) => void,
): () => void {
  return subscribeToDailyLogs(undefined, startDate, endDate, callback, onError);
}

export function subscribeToDailyReportsByFarms(
  farmIds: string[],
  startDate: string,
  endDate: string,
  callback: (reports: NormalizedReport[]) => void,
  onError?: (error: Error) => void,
): () => void {
  return subscribeToDailyLogs(farmIds, startDate, endDate, callback, onError);
}

export function subscribeToDailyReportsByFarm(
  farmId: string,
  startDate: string,
  endDate: string,
  callback: (reports: NormalizedReport[]) => void,
  onError?: (error: Error) => void,
): () => void {
  return subscribeToDailyReportsByFarms([farmId], startDate, endDate, callback, onError);
}

export function subscribeToDailyReportsByDate(
  submissionDate: string,
  callback: (reports: NormalizedReport[]) => void,
  onError?: (error: Error) => void,
): () => void {
  return subscribeToAllDailyReports(submissionDate, submissionDate, callback, onError);
}

export async function getReportsByFarm(
  farmId: string,
  startDate: string,
  endDate: string,
): Promise<NormalizedReport[]> {
  return fetchAllReportsMerged(startDate, endDate, [farmId]);
}

export async function getReportsByFarms(
  farmIds: string[],
  startDate: string,
  endDate: string,
): Promise<NormalizedReport[]> {
  return fetchAllReportsMerged(startDate, endDate, farmIds);
}

export async function getAllReports(
  startDate: string,
  endDate: string,
): Promise<NormalizedReport[]> {
  return fetchAllReportsMerged(startDate, endDate);
}

export async function getReportsByDate(submissionDate: string): Promise<NormalizedReport[]> {
  return fetchAllReportsMerged(submissionDate, submissionDate);
}
