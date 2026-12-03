export const LOW_CONFIDENCE_NO_FINDINGS_WARNING = 'Gemini Flash Lite or an unrecorded reviewer returned no findings. This is not a reliable clean verdict; use a stronger transcript-review model or manually check the report transcripts and audio.';

export type QaReportStatusInput = {
  reviewComplete?: boolean;
  findings: unknown[];
  reviewCoverageWarnings?: string[];
  transcriptCrossCheckAvailable?: boolean;
  audioReviewCompleted?: boolean;
  videoReviewCompleted?: boolean;
};
export type QaProjectStatus = 'Ready' | 'Mistake' | 'Failed' | 'In progress';

export type HumanReviewQueueProject = {
  folderId?: string;
  status: QaProjectStatus | 'Example';
  reviewed?: boolean;
  readOnly?: boolean;
  isExample?: boolean;
};

export function pendingHumanReviewProjects<T extends HumanReviewQueueProject>(projects: readonly T[], folderId: string): T[] {
  return projects.filter(project =>
    project.folderId === folderId
    && !project.reviewed
    && !project.readOnly
    && !project.isExample
    && (project.status === 'Mistake' || project.status === 'Ready'),
  );
}

export function isQaReviewComplete(report?: QaReportStatusInput | null) {
  if (report?.reviewComplete === true) return true;
  const warnings = report?.reviewCoverageWarnings || [];
  return warnings.length === 1
    && warnings[0] === LOW_CONFIDENCE_NO_FINDINGS_WARNING
    && report?.transcriptCrossCheckAvailable === true
    && report?.audioReviewCompleted === true
    && report?.videoReviewCompleted === true;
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
  const error = job.errorMessage?.trim();
  const lowConfidenceOnly = error === LOW_CONFIDENCE_NO_FINDINGS_WARNING
    || error === `QA review incomplete: ${LOW_CONFIDENCE_NO_FINDINGS_WARNING}`;
  return error && !lowConfidenceOnly ? 'Failed' : 'Ready';
}
