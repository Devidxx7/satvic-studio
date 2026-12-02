export type QaReportStatusInput = { reviewComplete?: boolean; findings: unknown[] };
export type QaProjectStatus = 'Ready' | 'Mistake' | 'Failed' | 'In progress';

export function isQaReviewComplete(report?: Pick<QaReportStatusInput, 'reviewComplete'> | null) {
  return report?.reviewComplete === true;
}

export function qaProjectStatus(report: QaReportStatusInput): QaProjectStatus {
  if (report.findings.length > 0) return 'Mistake';
  return isQaReviewComplete(report) ? 'Ready' : 'Failed';
}

export function qaReportStatusLabel(report: QaReportStatusInput): string {
  const findingCount = report.findings.length;
  if (findingCount > 0) return `${findingCount} ${findingCount === 1 ? 'mistake' : 'mistakes'} found`;
  return isQaReviewComplete(report) ? '0 mistakes found' : 'Failed';
}

export function qaJobProjectStatus(job: { status: string; issueCount?: number | null; errorMessage?: string | null }): QaProjectStatus {
  if (job.status === 'failed') return 'Failed';
  if (job.status !== 'completed') return 'In progress';
  if (job.issueCount && job.issueCount > 0) return 'Mistake';
  return job.errorMessage?.trim() ? 'Failed' : 'Ready';
}
