'use client';

import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { createPortal } from 'react-dom';
import { uploadFileToB2 } from '@/lib/b2/client-upload';
import ProductDashboardShell from '@/features/dashboard/client/ProductDashboardShell';
import type { ChannelId } from '@/features/products/registry';
import IndiaCommunityMapCard, { languagesForIndiaState } from '@/features/dashboard/client/IndiaCommunityMapCard';
import FolderReviewCalendarCard from '@/features/dashboard/client/FolderReviewCalendarCard';
import IncomingVideoRequests, { type IncomingVideoProjectFolder, type IncomingVideoRequest } from '@/features/products/satvic-fluid/client/IncomingVideoRequests';
import FolderYoutubePublish from '@/features/products/satvic-fluid/client/FolderYoutubePublish';
import LanguagePicker from '@/features/products/satvic-fluid/client/LanguagePicker';
import {
  Activity, AlertCircle, ArrowDown, ArrowDownToLine, ArrowLeft, ArrowRight, CalendarDays, Calculator, Check, CheckCheck,
  ChevronLeft, ChevronRight, Clock3, FileAudio, FileText, ExternalLink, Folder, FolderPlus, FolderOpen, Headphones, Languages,
  Instagram, LoaderCircle, MoreHorizontal, Pause, Pencil, Play, Plus, RefreshCw, Search, Share2, ShieldCheck,
  Trash2, Upload, X, Youtube, Zap,
} from 'lucide-react';
import { isQaReviewComplete, LOW_CONFIDENCE_NO_FINDINGS_WARNING, qaJobProjectStatus, qaProjectStatus, qaReportStatusLabel } from '@/lib/qa/review-status';
import { withChannelId } from '@/lib/products/channel-scope';

type Issue = { title: string; detail: string; time?: string; source?: string; severity: 'critical' | 'review' | 'info'; category?: string; sourceStart?: number; sourceEnd?: number; dubStart?: number; dubEnd?: number; evidenceStatus?: 'cross-checked' | 'audio-only' | 'transcript-only' | 'visual-only'; sourceQuote?: string; dubQuote?: string; backTranslationQuote?: string };
type WorkflowProgressStage = 'uploaded' | 'sending_to_sarvam' | 'dubbing' | 'dubbing_complete' | 'saaras_transcription' | 'transcripts_complete' | 'gemini_voice_review' | 'transcript_comparison' | 'completed';
type Project = { title: string; source: string; target: string; status: 'Mistake' | 'In progress' | 'Ready' | 'Failed' | 'Example'; issues: number; date: string; createdAt?: string; updatedAt?: string; videoType?: VideoFormType | null; color: string; initials: string; jobId?: string; sarvamJobId?: string | null; folderId?: string; completedSeconds?: number; sourceDurationSeconds?: number; workflowMode?: 'sarvam' | 'review'; workflowStage?: WorkflowProgressStage | null; voiceReviewCompleted?: boolean; transcriptReviewCompleted?: boolean; reviewed?: boolean; emailNotificationsEnabled?: boolean; notificationEmail?: string; errorMessage?: string; originalVideoUrl?: string | null; dubbedVideoUrl?: string | null; dubbedAvailable?: boolean; isExample?: boolean; readOnly?: boolean };
type VideoFormType = 'short' | 'long';
type ProjectFolder = { id: string; name: string; channel_id: ChannelId; created_at: string; video_type: VideoFormType | null; is_shared: boolean; is_owner: boolean; source_url?: string | null; target_languages?: string[] | null; video_manager_request_id?: string | null };
type FolderProgress = { total: number; dubbed: number; qaReports: number; inProgress: number; mistakes: number; failed: number };
type TranscriptSegment = { start: number; end: number; text: string; words?: { start: number; end: number; text: string }[] };
type AnalysisReport = { project: string; sourceLanguage: string; targetLanguage: string; createdAt: string; originalTranscript: string; dubbedTranscript: string; backTranslation: string; findings: Issue[]; disclaimer: string; originalSegments: TranscriptSegment[]; dubbedSegments: TranscriptSegment[]; timestampsAvailable: boolean; transcriptionEngine: string; originalTranscriptionEngine?: string; dubbedTranscriptionEngine?: string; semanticReviewEngine: string | null; transcriptCrossCheckAvailable: boolean; transcriptCrossCheckError?: string | null; audioReviewCompleted?: boolean; audioReviewEngine?: string; audioReviewFindingCount?: number; audioReviewChunkCount?: number; videoReviewCompleted?: boolean; videoReviewEngine?: string; videoReviewFindingCount?: number; transcriptReviewChunkCount?: number; reviewCoverageWarnings?: string[]; reviewComplete?: boolean; generatedBySarvam?: boolean; originalVideoUrl?: string | null; dubbedVideoUrl?: string | null; originalB2Key?: string | null; dubbedB2Key?: string | null; reportB2Key?: string | null };
function projectStatusLabel(project: Project) {
  if (project.reviewed) return 'Ready';
  return project.status === 'Ready' ? 'No mistake' : project.status;
}

function projectStatusClass(project: Project) {
  if (project.reviewed) return 'reviewed';
  return project.status === 'Ready' ? 'no-mistake' : project.status.toLowerCase().replace(' ', '-');
}
type Preflight = { fingerprint: string; geminiModel: string; cleanupNeeded: boolean; storage: { availableBytes: number; requiredBytes: number; cleanedBytes?: number }; limitations: string; durationSeconds?: number };
type SpeakerProviderResult = { speakerCount: number; speakers: { id: string; firstSeenSeconds: number; turnCount: number }[]; segments: { speakerId: string; startSeconds: number; endSeconds: number; text: string }[]; note: string; model: string };
type SpeakerProviderOutcome = { result: SpeakerProviderResult | null; error: string | null };
type SpeakerDetection = { deepgram: SpeakerProviderOutcome };

const initialProjects: Project[] = [];
const ALL_VIDEOS_FOLDER_ID = '__all_videos__';
const emptyFolderProgress: FolderProgress = { total: 0, dubbed: 0, qaReports: 0, inProgress: 0, mistakes: 0, failed: 0 };
const exampleProject: Project = { title: 'Hindi–Marathi', source: 'Hindi', target: 'Marathi', status: 'Example', issues: 0, date: 'Shared demo', color: 'lilac', initials: 'HI', isExample: true };
const issues: Issue[] = [];
const sourceLanguages = [
  'Auto-detect', 'Hindi', 'English', 'Marathi', 'Bengali', 'Gujarati', 'Tamil', 'Telugu', 'Kannada', 'Punjabi', 'Malayalam', 'Odia', 'Assamese',
  'Bodo', 'Dogri', 'Kashmiri', 'Konkani', 'Maithili', 'Manipuri', 'Nepali', 'Sanskrit', 'Santali', 'Sindhi', 'Urdu',
  'Arabic', 'Chinese (Mandarin)', 'Dutch', 'French', 'German', 'Indonesian', 'Italian', 'Japanese', 'Korean', 'Polish', 'Portuguese', 'Russian', 'Spanish', 'Turkish', 'Vietnamese',
];
const deepgramSpeakerLanguages = new Set(['English', 'Hindi', 'Bengali', 'Gujarati', 'Kannada', 'Marathi', 'Malayalam', 'Odia', 'Punjabi', 'Tamil', 'Telugu', 'Assamese', 'Urdu', 'Sanskrit', 'Nepali']);
const saarasQaLanguages = new Set(['English', 'Hindi', 'Bengali', 'Gujarati', 'Kannada', 'Malayalam', 'Marathi', 'Odia', 'Punjabi', 'Tamil', 'Telugu', 'Assamese', 'Urdu', 'Nepali', 'Konkani', 'Kashmiri', 'Sindhi', 'Sanskrit', 'Santali', 'Manipuri', 'Bodo', 'Maithili', 'Dogri']);

type WorkflowStepState = 'done' | 'active' | 'waiting' | 'failed' | 'incomplete';
type WorkflowStep = { id: WorkflowProgressStage; title: string; detail: string; milestone?: boolean };

function workflowStepsFor(project: Project): WorkflowStep[] {
  if (project.workflowMode === 'review') {
    return [
      { id: 'uploaded', title: 'Videos uploaded', detail: 'Original and dubbed videos are in your project.', milestone: true },
      { id: 'saaras_transcription', title: 'Saaras transcription', detail: 'Both audio tracks are being transcribed.' },
      { id: 'transcripts_complete', title: 'Transcripts ready', detail: 'Source and dubbed transcripts are ready.', milestone: true },
      { id: 'gemini_voice_review', title: 'Gemini voice review', detail: 'Listening for meaning, pronunciation, and audio issues.' },
      { id: 'transcript_comparison', title: 'Transcript comparison', detail: 'Checking the original against the dub.' },
      { id: 'completed', title: 'QA complete', detail: 'Your report is ready.', milestone: true },
    ];
  }
  return [
    { id: 'uploaded', title: 'Video uploaded', detail: 'Your source video is stored securely.', milestone: true },
    { id: 'sending_to_sarvam', title: 'Sending to Sarvam', detail: 'Preparing the source for dubbing.' },
    { id: 'dubbing', title: 'Sarvam dubbing', detail: 'The dubbed video is being created.' },
    { id: 'dubbing_complete', title: 'Dubbing complete', detail: 'The dubbed video is ready.', milestone: true },
    { id: 'saaras_transcription', title: 'Saaras transcription', detail: 'Saaras transcribes both the original and dubbed audio tracks.' },
    { id: 'transcripts_complete', title: 'Transcripts ready', detail: 'Both transcripts are ready for review.', milestone: true },
    { id: 'gemini_voice_review', title: 'Gemini voice review', detail: 'Listening to both tracks for spoken issues.' },
    { id: 'transcript_comparison', title: 'Transcript comparison', detail: 'Comparing what was said in the source and dub.' },
    { id: 'completed', title: 'QA complete', detail: 'Your report is ready.', milestone: true },
  ];
}

function workflowStepState(project: Project, step: WorkflowStep, steps: WorkflowStep[]): WorkflowStepState {
  const finished = project.status === 'Ready' || project.status === 'Mistake';
  const currentIndex = project.workflowStage ? steps.findIndex(item => item.id === project.workflowStage) : -1;
  const stepIndex = steps.findIndex(item => item.id === step.id);

  if (step.id === 'gemini_voice_review' && project.voiceReviewCompleted === true) return 'done';
  if (step.id === 'transcript_comparison' && project.transcriptReviewCompleted === true) return 'done';
  const isAiReview = step.id === 'gemini_voice_review' || step.id === 'transcript_comparison';
  const aiReviewIncomplete = step.id === 'gemini_voice_review'
    ? project.voiceReviewCompleted === false
    : project.transcriptReviewCompleted === false;
  if (isAiReview && aiReviewIncomplete && project.status === 'In progress'
    && (project.workflowStage === 'gemini_voice_review' || project.workflowStage === 'transcript_comparison')) return 'active';
  if (finished && currentIndex < 0) return 'done';
  if (finished && step.id === 'gemini_voice_review' && project.voiceReviewCompleted === undefined) return 'done';
  if (finished && step.id === 'transcript_comparison' && project.transcriptReviewCompleted === undefined) return 'done';
  if (finished && (step.id === 'gemini_voice_review' && project.voiceReviewCompleted === false
    || step.id === 'transcript_comparison' && project.transcriptReviewCompleted === false)) return 'incomplete';
  if (project.status === 'Failed' && project.workflowStage) {
    const currentStep = steps.find(item => item.id === project.workflowStage);
    const failedIndex = currentStep?.milestone && currentStep.id !== 'completed' ? currentIndex + 1 : currentIndex;
    if (stepIndex === failedIndex) return 'failed';
  }
  if (project.workflowStage && currentIndex > stepIndex) return 'done';
  if (project.workflowStage === step.id) {
    if (step.milestone) return 'done';
    return project.status === 'Failed' ? 'failed' : 'active';
  }
  if (step.id === 'completed') {
    if (finished) return 'done';
    return project.status === 'Failed' ? 'failed' : 'waiting';
  }
  if (!project.workflowStage && project.status === 'In progress') {
    return step.id === 'uploaded' ? 'done' : step.id === (project.workflowMode === 'review' ? 'saaras_transcription' : 'sending_to_sarvam') ? 'active' : 'waiting';
  }
  if (project.status === 'Failed' && currentIndex < 0) {
    const failureStep = project.workflowMode === 'sarvam' && !project.dubbedAvailable ? 'sending_to_sarvam' : 'saaras_transcription';
    return step.id === failureStep ? 'failed' : stepIndex < steps.findIndex(item => item.id === failureStep) ? 'done' : 'waiting';
  }
  return 'waiting';
}

function WorkflowProgressDock({ project, onClose }: { project: Project; onClose: () => void }) {
  const steps = workflowStepsFor(project);
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [onClose]);

  return (
    <div className="workflow-progress-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="workflow-progress-dock" role="dialog" aria-modal="true" aria-labelledby="workflow-progress-title">
        <header className="workflow-progress-header">
          <div>
            <span className="section-kicker">VIDEO PROGRESS</span>
            <h2 id="workflow-progress-title">{project.title}</h2>
            <p>{project.status === 'In progress'
              ? project.emailNotificationsEnabled && project.notificationEmail
                ? `We’ll email ${project.notificationEmail} when dubbing and QA are complete.`
                : 'Progress is saved here. Email updates are not configured for this account.'
              : project.status === 'Failed' ? 'This job stopped before all steps finished.' : 'The workflow is complete. Open the project to view its report.'}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close progress"><X size={18}/></button>
        </header>
        <ol className="workflow-progress-list">
          {steps.map(step => {
            const state = workflowStepState(project, step, steps);
            return <li className={`workflow-progress-step ${state}`} key={step.id}>
              <span className="workflow-progress-mark" aria-hidden="true">
                {state === 'done' ? <Check size={14}/> : state === 'active' ? <LoaderCircle size={14} className="spin"/> : state === 'failed' ? <AlertCircle size={14}/> : state === 'incomplete' ? <AlertCircle size={14}/> : <span/>}
              </span>
              <span className="workflow-progress-copy"><b>{step.title}</b><small>{state === 'failed' ? project.errorMessage || 'This step could not be completed.' : state === 'incomplete' ? 'This required check failed to finish.' : step.detail}</small></span>
              <span className="workflow-progress-state">{state === 'done' ? 'Done' : state === 'active' ? 'In progress' : state === 'failed' ? 'Stopped' : state === 'incomplete' ? 'Failed' : 'Waiting'}</span>
            </li>;
          })}
        </ol>
      </section>
    </div>
  );
}

const languages = ['Tamil', 'Telugu', 'Gujarati', 'Kannada', 'Bengali', 'Marathi', 'Punjabi', 'Malayalam', 'Hindi', 'English', 'Assamese', 'Odia'];
const sarvamLanguageCodes: Record<string, string> = {
  English: 'en-IN', Hindi: 'hi-IN', Tamil: 'ta-IN', Telugu: 'te-IN', Gujarati: 'gu-IN',
  Kannada: 'kn-IN', Bengali: 'bn-IN', Marathi: 'mr-IN', Punjabi: 'pa-IN', Malayalam: 'ml-IN',
  Odia: 'or-IN', Assamese: 'as-IN',
  Bodo: 'brx-IN', Dogri: 'doi-IN', Kashmiri: 'ks-IN', Konkani: 'kok-IN', Maithili: 'mai-IN',
  Manipuri: 'mni-IN', Nepali: 'ne-IN', Sanskrit: 'sa-IN', Santali: 'sat-IN', Sindhi: 'sd-IN', Urdu: 'ur-IN',
  Arabic: 'ar-SA', 'Chinese (Mandarin)': 'zh-CN', Dutch: 'nl-NL', French: 'fr-FR', German: 'de-DE',
  Indonesian: 'id-ID', Italian: 'it-IT', Japanese: 'ja-JP', Korean: 'ko-KR', Polish: 'pl-PL',
  Portuguese: 'pt-BR', Russian: 'ru-RU', Spanish: 'es-ES', Turkish: 'tr-TR', Vietnamese: 'vi-VN',
};
const cx = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ');
const localDateKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const formatTime = (seconds: number) => `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${Math.floor(seconds % 60).toString().padStart(2, '0')}`;
function sarvamStudioEditorUrl(jobId: string, targetLanguage: string) {
  const languageCode = sarvamLanguageCodes[targetLanguage];
  if (!languageCode) return null;
  const url = new URL(`https://indus.sarvam.ai/creator-studio/dubbing/${encodeURIComponent(jobId)}`);
  url.searchParams.set('lang', languageCode);
  return url.toString();
}
const clipKey = (videoId: string, start: number, end?: number) => `${videoId}:${start}:${end ?? ''}`;
function quoteTimeRange(segments: TranscriptSegment[], phrase: string) {
  const terms = (phrase.toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []);
  if (!terms.length || !segments.length) return null;
  let best: { score: number; segment: TranscriptSegment } | null = null;
  for (const segment of segments) {
    const text = segment.text.toLocaleLowerCase();
    const score = terms.filter(term => text.includes(term)).length / terms.length;
    if (!best || score > best.score) best = { score, segment };
  }

  return best && best.score >= 0.34 ? { start: best.segment.start, end: best.segment.end } : null;
}
function findingTimeRange(issue: Issue, segments: TranscriptSegment[], side: 'source' | 'dub') {
  const start = side === 'source' ? issue.sourceStart : issue.dubStart;
  const end = side === 'source' ? issue.sourceEnd : issue.dubEnd;
  if (issue.evidenceStatus === 'transcript-only') {
    const located = quoteTimeRange(segments, side === 'source' ? issue.sourceQuote || '' : issue.dubQuote || '');
    if (located) return located;
  }
  return { start, end };
}
function findingDetail(issue: Issue) {
  const legacyNumbers = issue.detail.match(/Source values:\s*(.*?)\s*·\s*Back-translation values:\s*(.*)/i);
  if (legacyNumbers) {
    return 'This older alert compared number lists, not the spoken sentences. It cannot show what the source said or what the dub said, so it does not identify a mistake. Play the clips to check this passage.';
  }
  return issue.detail;
}
const formatDuration = (seconds: number) => seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
const estimateWorkflowTime = (videoMinutes: number) => {
  const seconds = videoMinutes * 60;
  const minimum = Math.max(60, Math.round(seconds * 0.45 + 45));
  const maximum = Math.max(180, Math.round(seconds * 1.7 + 120));
  return `${formatDuration(minimum)}–${formatDuration(maximum)}`;
};
const formatEstimate = (value: number, currency: 'INR' | 'USD') => new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: currency === 'INR' ? 2 : 4, minimumFractionDigits: currency === 'INR' ? 2 : 4 }).format(value);
const remainingEstimate = (range: { min: number; max: number } | null, elapsed: number) => {
  if (!range) return 'Estimating from video duration…';
  if (elapsed >= range.max) return 'Taking longer than the initial estimate';
  const min = Math.max(0, range.min - elapsed);
  const max = Math.max(0, range.max - elapsed);
  return `${formatDuration(min)}–${formatDuration(max)} estimated left`;
};

function SarvamLogoMark() {
  return <span className="sarvam-mark-wrap"><img className="sarvam-mark" src="/sarvamlogo.svg" alt="" aria-hidden="true" /></span>;
}

function FolderPlatformBadges({ videoType }: { videoType: VideoFormType }) {
  return <span className="folder-platforms" role="group" aria-label={videoType === 'short' ? 'Short-form platforms' : 'Long-form platform'}>
    {videoType === 'short' ? <>
      <span className="folder-platform-badge instagram"><Instagram size={13} aria-hidden="true"/> Instagram Reels</span>
      <span className="folder-platform-badge youtube"><Youtube size={13} aria-hidden="true"/> YouTube Shorts</span>
    </> : <span className="folder-platform-badge youtube"><Youtube size={13} aria-hidden="true"/> YouTube</span>}
  </span>;
}

async function readApiJson(response: Response): Promise<Record<string, any>> {
  const raw = await response.text();
  try {
    return JSON.parse(raw) as Record<string, any>;
  } catch {
    if (response.status === 413 || /request entity too large|function_payload_too_large|payload too large/i.test(raw)) {
      throw new Error('Vercel rejected this video because the current upload path sends it through an API function, which has a 4.5 MB request limit. This deployment needs direct Vercel Blob uploads before it can accept normal video files.');
    }
    throw new Error(`The server returned a non-JSON response (HTTP ${response.status}): ${raw.slice(0, 180).replace(/\s+/g, ' ') || 'empty response'}`);
  }
}

function readMediaDuration(file: File): Promise<number> {
  return new Promise(resolve => {
    const media = document.createElement(file.type.startsWith('audio/') ? 'audio' : 'video');
    const url = URL.createObjectURL(file);
    let completed = false;
    let timer = 0;
    const finish = (duration: number) => {
      if (completed) return;
      completed = true;
      window.clearTimeout(timer);
      media.removeAttribute('src');
      URL.revokeObjectURL(url);
      resolve(Number.isFinite(duration) ? duration : 0);
    };
    media.preload = 'metadata';
    media.onloadedmetadata = () => finish(media.duration);
    media.onerror = () => finish(0);
    media.src = url;
    timer = window.setTimeout(() => finish(0), 8000);
  });
}

function readRemoteMediaDuration(url: string): Promise<number> {
  return new Promise(resolve => {
    const media = document.createElement('video');
    let completed = false;
    let timer = 0;
    const finish = (duration: number) => {
      if (completed) return;
      completed = true;
      window.clearTimeout(timer);
      media.onloadedmetadata = null;
      media.onerror = null;
      media.removeAttribute('src');
      media.load();
      resolve(Number.isFinite(duration) ? duration : 0);
    };
    timer = window.setTimeout(() => finish(0), 15000);
    media.preload = 'metadata';
    media.onloadedmetadata = () => finish(media.duration);
    media.onerror = () => finish(0);
    media.src = url;
    media.load();
  });
}

export default function SatvicFluidDashboard({ productId, initialAccountEmail = '', initialAccountAvatar = 'sage' }: { productId: ChannelId; initialAccountEmail?: string; initialAccountAvatar?: string; initialAccountUserId: string }) {
  const router = useRouter();
  const channelApi = (path: string) => withChannelId(path, productId);
  const [projects, setProjects] = useState<Project[]>(productId === 'satvic-movement' ? [exampleProject] : initialProjects);
  const [jobHistoryState, setJobHistoryState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [incomingRequests, setIncomingRequests] = useState<IncomingVideoRequest[]>([]);
  const projectsRef = useRef(projects);
  const jobHistoryLoaded = useRef(false);
  const jobsRefreshInFlight = useRef(false);
  const activeDetailJobId = useRef<string | null>(null);
  const [folders, setFolders] = useState<ProjectFolder[]>([]);
  const [foldersLoading, setFoldersLoading] = useState(true);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [selectedMapState, setSelectedMapState] = useState<string | null>(null);
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [folderVideoType, setFolderVideoType] = useState<VideoFormType | null>(null);
  const [folderSaving, setFolderSaving] = useState(false);
  const [folderTypeAssignmentId, setFolderTypeAssignmentId] = useState<string | null>(null);
  const [folderTypeAssignmentSaving, setFolderTypeAssignmentSaving] = useState(false);
  const [folderError, setFolderError] = useState('');
  const [folderDeleteConfirmOpen, setFolderDeleteConfirmOpen] = useState(false);
  const [deletingFolderId, setDeletingFolderId] = useState<string | null>(null);
  const [renameFolderOpen, setRenameFolderOpen] = useState(false);
  const [renameFolderName, setRenameFolderName] = useState('');
  const [renameFolderError, setRenameFolderError] = useState('');
  const [renameFolderSaving, setRenameFolderSaving] = useState(false);
  const [sharingFolderId, setSharingFolderId] = useState<string | null>(null);
  const [projectFolderId, setProjectFolderId] = useState('');
  const [workflowProjectOpen, setWorkflowProjectOpen] = useState(false);
  const [workflowProjectCreating, setWorkflowProjectCreating] = useState(false);
  const [workflowProjectName, setWorkflowProjectName] = useState('');
  const [workflowVideoType, setWorkflowVideoType] = useState<VideoFormType | null>(null);
  const [workflowProjectError, setWorkflowProjectError] = useState('');
  const [workflowProjectBusy, setWorkflowProjectBusy] = useState(false);
  const [movingProjectId, setMovingProjectId] = useState<string | null>(null);
  const [reviewingProjectId, setReviewingProjectId] = useState<string | null>(null);
  const [accountEmail, setAccountEmail] = useState(initialAccountEmail);
  const [activeTab, setActiveTab] = useState('All projects');
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [spotlightClosing, setSpotlightClosing] = useState(false);
  const [spotlightOrigin, setSpotlightOrigin] = useState({ x: 325, y: 30 });
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const spotlightCloseTimerRef = useRef<number | null>(null);
  const autoRenamedProjectIds = useRef(new Set<string>());
  const [projectMenuId, setProjectMenuId] = useState<string | null>(null);
  const [projectMenuPosition, setProjectMenuPosition] = useState<{ top: number; left: number } | null>(null);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [deletingProjectId, setDeletingProjectId] = useState<string | null>(null);
  const [downloadingProjectId, setDownloadingProjectId] = useState<string | null>(null);
  const [modal, setModal] = useState(false);
  const [details, setDetails] = useState<Project | null>(null);
  const [progressProjectId, setProgressProjectId] = useState<string | null>(null);
  const [reportPage, setReportPage] = useState(false);
  const [reportDeleteConfirmOpen, setReportDeleteConfirmOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [source, setSource] = useState('Hindi');
  const [target, setTarget] = useState('Tamil');
  const [targetLanguages, setTargetLanguages] = useState<string[]>(['Tamil']);
  const [generationMode, setGenerationMode] = useState<'sarvam' | 'existing'>('sarvam');
  const [speakerCount, setSpeakerCount] = useState('');
  const [preparedOriginalB2Key, setPreparedOriginalB2Key] = useState<string | null>(null);
  const [speakerDetection, setSpeakerDetection] = useState<SpeakerDetection | null>(null);
  const [speakerDetectionAttempted, setSpeakerDetectionAttempted] = useState(false);
  const [speakerDetectionError, setSpeakerDetectionError] = useState('');
  const [speakerCountSource, setSpeakerCountSource] = useState<'Deepgram' | 'Manual' | ''>('');
  const [cancelingSpeakerCheck, setCancelingSpeakerCheck] = useState(false);
  const [projectName, setProjectName] = useState('');
  const [originalFile, setOriginalFile] = useState<File | null>(null);
  const [dubbedFile, setDubbedFile] = useState<File | null>(null);
  const [report, setReport] = useState<AnalysisReport | null>(null);
  const [latestReport, setLatestReport] = useState<AnalysisReport | null>(null);
  const [playingClip, setPlayingClip] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const speakerDetectionAbortRef = useRef<AbortController | null>(null);
  const speakerCancellationRequestedRef = useRef(false);
  const [retryingQaJobId, setRetryingQaJobId] = useState<string | null>(null);
  const [checkingReadiness, setCheckingReadiness] = useState(false);
  const [preflight, setPreflight] = useState<Preflight | null>(null);
  const [b2Configured, setB2Configured] = useState(false);
  const [archiveMenuOpen, setArchiveMenuOpen] = useState(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [renameProjectOpen, setRenameProjectOpen] = useState(false);
  const [renameProjectValue, setRenameProjectValue] = useState('');
  const [renameProjectBusy, setRenameProjectBusy] = useState(false);
  const [costEstimateOpen, setCostEstimateOpen] = useState(false);
  const [costRefreshBusy, setCostRefreshBusy] = useState(false);
  const [costEstimateClosing, setCostEstimateClosing] = useState(false);
  const [costEstimatePage, setCostEstimatePage] = useState(false);
  const [usdInrRate, setUsdInrRate] = useState<number | null>(null);
  const [exchangeRateDate, setExchangeRateDate] = useState<string | null>(null);
  const [exchangeRateLoading, setExchangeRateLoading] = useState(false);
  const [costEstimateSelectedFolderId, setCostEstimateSelectedFolderId] = useState<string | null>(null);
  const [costDockOrigin, setCostDockOrigin] = useState({ x: 500, y: 380 });
  const costEstimateButtonRef = useRef<HTMLButtonElement>(null);
  const [costDurations, setCostDurations] = useState<Record<string, string>>({});
  const [costWorkflowModes, setCostWorkflowModes] = useState<Record<string, 'sarvam' | 'review'>>({});
  const [costRates, setCostRates] = useState({
    dubbingPerMinute: 40,
    speechToTextPerMinute: 0.49,
    geminiInputUsdPerMillion: 0.75,
    geminiOutputUsdPerMillion: 3.75,
    geminiInputTokensPerMinute: 3500,
    geminiOutputTokensPerMinute: 500,
  });
  const [analysisProgress, setAnalysisProgress] = useState({ stage: '', percent: 0, status: 'idle' as 'idle' | 'processing' | 'complete' | 'error', startedAt: 0 });
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [estimatedRange, setEstimatedRange] = useState<{ min: number; max: number } | null>(null);
  const [activeWorkflow, setActiveWorkflow] = useState<'generate-sarvam' | 'start-review'>('generate-sarvam');
  const [workflowDashboardOpen, setWorkflowDashboardOpen] = useState(false);
  const [selectedVideoType, setSelectedVideoType] = useState<VideoFormType>('short');
  const [selectedTaskDate, setSelectedTaskDate] = useState<string | null>(null);
  const [visibleTaskMonth, setVisibleTaskMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const isSarvamWorkflow = activeWorkflow === 'generate-sarvam';
  const workflow = { action: isSarvamWorkflow ? 'Generate with Sarvam' : 'Start a review' };
  const completedSarvamDubs = useMemo(() => projects.filter(project =>
    !project.isExample &&
    !project.readOnly &&
    project.workflowMode === 'sarvam' &&
    (project.status === 'Ready' || project.status === 'Mistake'),
  ).length, [projects]);
  const showSarvamGuide = jobHistoryState === 'ready' && completedSarvamDubs < 4;
  const progressProject = progressProjectId ? projects.find(project => project.jobId === progressProjectId) : null;
  const continueWorkflowInProject = (folderId: string) => {
    setGenerationMode(isSarvamWorkflow ? 'sarvam' : 'existing');
    setSpeakerCount('');
    setSpeakerCountSource('');
    setPreparedOriginalB2Key(null);
    setSpeakerDetection(null);
    setSpeakerDetectionAttempted(false);
    setSpeakerDetectionError('');
    speakerCancellationRequestedRef.current = false;
    setPreflight(null);
    setProjectFolderId(folderId);
    setWorkflowProjectOpen(false);
    setWorkflowProjectCreating(false);
    setModal(true);
  };
  const openSpotlight = () => {
    if (spotlightCloseTimerRef.current !== null) window.clearTimeout(spotlightCloseTimerRef.current);
    const trigger = searchTriggerRef.current?.getBoundingClientRect();
    if (trigger) {
      const edgePadding = window.innerWidth <= 600 ? 10 : 18;
      const panelWidth = Math.min(650, window.innerWidth - edgePadding * 2);
      const panelLeft = (window.innerWidth - panelWidth) / 2;
      const panelTop = window.innerWidth <= 600 ? 68 : Math.min(150, Math.max(70, window.innerHeight * 0.15));
      setSpotlightOrigin({ x: trigger.left + trigger.width / 2 - panelLeft, y: trigger.top + trigger.height / 2 - panelTop });
    }
    setSpotlightClosing(false);
    setSearchOpen(true);
  };
  const closeSpotlight = () => {
    if (!searchOpen || spotlightClosing) return;
    setSpotlightClosing(true);
    spotlightCloseTimerRef.current = window.setTimeout(() => {
      setQuery('');
      setSearchOpen(false);
      setSpotlightClosing(false);
      spotlightCloseTimerRef.current = null;
    }, 190);
  };
  const openActiveWorkflow = () => {
    const selectedTargets = generationMode === 'sarvam' ? targetLanguages : [target];
    setProjectName(selectedTargets.length ? `${source} to ${selectedTargets.join(', ')}` : source);
    setWorkflowProjectError('');
    setWorkflowProjectName('');
    setWorkflowProjectCreating(false);
    if (activeFolderId) {
      const folder = folders.find(item => item.id === activeFolderId);
      setWorkflowVideoType(folder?.video_type || selectedVideoType);
      continueWorkflowInProject(folder?.is_owner || folder?.is_shared ? activeFolderId : '');
      return;
    }
    setWorkflowVideoType(selectedVideoType);
    setWorkflowProjectOpen(true);
  };

  async function createWorkflowProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = workflowProjectName.trim();
    if (!name || workflowProjectBusy) return;
    setWorkflowProjectBusy(true);
    setWorkflowProjectError('');
    try {
      if (!workflowVideoType) throw new Error('Choose Short-form or Long-form before creating a project.');
      const response = await fetch(channelApi('/api/folders'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, videoType: workflowVideoType }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not create this project.');
      const folder = body.folder as ProjectFolder;
      setFolders(current => [folder, ...current.filter(item => item.id !== folder.id)]);
      setActiveFolderId(folder.id);
      setWorkflowProjectName('');
      continueWorkflowInProject(folder.id);
    } catch (error) {
      setWorkflowProjectError(error instanceof Error ? error.message : 'Could not create this project.');
    } finally {
      setWorkflowProjectBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    fetch('/api/jobs/b2-status', { cache: 'no-store' }).then(response => response.json()).then(body => { if (active) setB2Configured(Boolean(body.configured)); }).catch(() => { if (active) setB2Configured(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);

  useEffect(() => {
    activeDetailJobId.current = details?.jobId ?? null;
  }, [details?.jobId]);

  useEffect(() => {
    jobHistoryLoaded.current = false;
    jobsRefreshInFlight.current = false;
    setProjects(productId === 'satvic-movement' ? [exampleProject] : []);
    setFolders([]);
    setFoldersLoading(true);
    setActiveFolderId(null);
    setIncomingRequests([]);
    setDetails(null);
    setReport(null);
    setJobHistoryState('loading');
  }, [productId]);

  useEffect(() => {
    let active = true;
    const refreshJobs = async (force = false) => {
      if (!active || document.visibilityState === 'hidden') return;
      if (!force && !projectsRef.current.some(project => project.status === 'In progress')) return;
      if (jobsRefreshInFlight.current) return;
      jobsRefreshInFlight.current = true;
      try {
        const response = await fetch(withChannelId('/api/jobs', productId), { cache: 'no-store' });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'Could not load account history.');
        if (!active) return;
        setAccountEmail(body.userEmail || '');
        const jobs = (body.jobs || []) as Array<{ id: string; run_id: string | null; sarvam_job_id?: string | null; project_name: string; source_language: string; target_language: string; video_type?: VideoFormType | null; folder_id?: string | null; original_video_url?: string | null; dubbed_available?: boolean; created_at: string; updated_at?: string; status: string; workflow_mode?: 'sarvam' | 'review' | null; workflow_stage?: WorkflowProgressStage | null; voice_review_completed?: boolean; transcript_review_completed?: boolean; user_reviewed?: boolean; issue_count?: number; error_message?: string | null; read_only?: boolean }>;
        const updates = await Promise.all(jobs.filter(job => ['running', 'queued'].includes(job.status)
          && job.id !== activeDetailJobId.current).map(async job => {
          const response = await fetch(withChannelId(`/api/jobs/${encodeURIComponent(job.id)}`, productId), { cache: 'no-store' });
          const body = await response.json().catch(() => ({}));
          if (!response.ok) return job;
          if (body.status === 'completed' && body.report) {
            const reviewWarning = body.report.reviewComplete === true
              ? null
              : body.report.transcriptCrossCheckError || body.report.reviewCoverageWarnings?.join(' ') || 'QA review incomplete.';
            return { ...job, status: 'completed', updated_at: new Date().toISOString(), issue_count: body.report.findings?.length || 0, error_message: reviewWarning };
          }
          if (body.status === 'failed') return { ...job, status: 'failed', updated_at: new Date().toISOString(), error_message: body.error || job.error_message || 'Background workflow failed. Open the project for details.' };
          return job;
        }));
        if (!active) return;
        const latest = new Map(updates.map(job => [job.id, job]));
        const merged = jobs.map(job => latest.get(job.id) || job);
        setProjects([...(productId === 'satvic-movement' ? [exampleProject] : []), ...merged.map((job) => {
          const completionMs = job.updated_at ? Date.parse(job.updated_at) - Date.parse(job.created_at) : NaN;
          const status: Project['status'] = qaJobProjectStatus({ status: job.status, issueCount: job.issue_count, errorMessage: job.error_message });
          const cleanCompletedJob = status === 'Ready';
          return { title: job.project_name, source: job.source_language, target: job.target_language, status, issues: job.issue_count || 0, date: new Date(job.created_at).toLocaleDateString(), createdAt: job.created_at, updatedAt: job.updated_at, videoType: job.video_type ?? null, color: 'lilac', initials: job.project_name.slice(0, 2).toUpperCase(), jobId: job.id, sarvamJobId: job.sarvam_job_id || null, folderId: job.folder_id || undefined, workflowMode: job.workflow_mode || (job.run_id ? 'sarvam' as const : 'review' as const), workflowStage: job.workflow_stage || null, voiceReviewCompleted: job.voice_review_completed, transcriptReviewCompleted: job.transcript_review_completed, reviewed: Boolean(job.user_reviewed), emailNotificationsEnabled: Boolean(body.emailNotificationsEnabled), notificationEmail: body.userEmail || '', originalVideoUrl: job.original_video_url || null, dubbedAvailable: Boolean(job.dubbed_available), completedSeconds: (job.status === 'completed' || job.status === 'failed') && Number.isFinite(completionMs) && completionMs >= 0 ? Math.round(completionMs / 1000) : undefined, errorMessage: cleanCompletedJob ? undefined : job.error_message || undefined, readOnly: Boolean(job.read_only) };
        })]);
        jobHistoryLoaded.current = true;
        setJobHistoryState('ready');
      } catch (error) {
        if (active && !jobHistoryLoaded.current) {
          setJobHistoryState('error');
          setNotice(error instanceof Error ? `Could not load projects: ${error.message}` : 'Could not load project history.');
        }
      }
      finally { jobsRefreshInFlight.current = false; }
    };
    void refreshJobs(true);
    const timer = window.setInterval(refreshJobs, 30_000);
    const onVisibilityChange = () => { if (document.visibilityState === 'visible') void refreshJobs(true); };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisibilityChange); };
  }, [productId]);

  useEffect(() => {
    let active = true;
    fetch(withChannelId('/api/folders', productId), { cache: 'no-store' })
      .then(async response => ({ response, body: await response.json().catch(() => ({})) }))
      .then(({ response, body }) => {
        if (!active) return;
        if (!response.ok) throw new Error(body.error || 'Could not load folders.');
        const loadedFolders = Array.isArray(body.folders) ? body.folders as ProjectFolder[] : [];
        setFolders(loadedFolders.map(folder => ({ ...folder, video_type: folder.video_type ?? 'short' })).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)));
      })
      .catch(error => { if (active) setNotice(error instanceof Error ? error.message : 'Could not load folders.'); })
      .finally(() => { if (active) setFoldersLoading(false); });
    return () => { active = false; };
  }, [productId]);

  useEffect(() => {
    const folderId = new URLSearchParams(window.location.search).get('folderId');
    if (!folderId || foldersLoading) return;
    const folder = folders.find(item => item.id === folderId);
    if (!folder) return;
    setSelectedVideoType(folder.video_type || 'short');
    setWorkflowDashboardOpen(true);
    setActiveFolderId(folder.id);
    setActiveTab('All projects');
    router.replace(`/dashboard/${productId}`, { scroll: false });
  }, [folders, foldersLoading, productId, router]);

  useEffect(() => {
    const runId = new URLSearchParams(window.location.search).get('qaRunId');
    if (!runId) return;
    const project = projects.find(item => item.jobId === runId);
    if (!project) return;
    setActiveWorkflow('start-review');
    setWorkflowDashboardOpen(true);
    setDetails(project);
    router.replace(`/dashboard/${productId}`, { scroll: false });
  }, [projects, productId, router]);

  useEffect(() => {
    if (!details?.jobId || details.isExample) {
      setReport(null);
      return;
    }
    let active = true;
    setReport(null);
    fetch(withChannelId(`/api/jobs/${encodeURIComponent(details.jobId)}`, productId), { cache: 'no-store' })
      .then(async response => ({ response, body: await response.json().catch(() => ({})) }))
      .then(({ response, body }) => {
        if (!active) return;
        if (response.ok && body.report) {
          const loadedReport = body.report as AnalysisReport;
          const status = qaProjectStatus(loadedReport);
          setReport(loadedReport);
          const updatedAt = new Date().toISOString();
          setDetails(current => current && current.jobId === details.jobId ? { ...current, status, updatedAt } : current);
          setProjects(current => current.map(project => project.jobId === details.jobId ? { ...project, status, updatedAt } : project));
        }
        else if (body.status === 'running') setNotice('This job is still running on the server. Check back here after it completes.');
        else if (body.status === 'failed' || !response.ok) {
          if (body.status === 'failed' && (body.originalVideoUrl || body.dubbedVideoUrl)) setDetails(current => current && current.jobId === details.jobId ? { ...current, originalVideoUrl: body.originalVideoUrl || current.originalVideoUrl, dubbedVideoUrl: body.dubbedVideoUrl || current.dubbedVideoUrl, dubbedAvailable: Boolean(body.dubbedVideoUrl || current.dubbedAvailable) } : current);
          setNotice(body.error || 'This job failed. Open the project for details.');
        }
      })
      .catch(() => { if (active) setNotice('Could not load this job report. Check your connection and try again.'); });
    return () => { active = false; };
  }, [details?.jobId, productId]);

  useEffect(() => {
    if (!details?.jobId || details.status !== 'In progress' || details.isExample) return;
    const jobId = details.jobId;
    let active = true;
    const refreshCurrentJob = async () => {
      try {
        const response = await fetch(withChannelId(`/api/jobs/${encodeURIComponent(jobId)}`, productId), { cache: 'no-store' });
        const body = await response.json().catch(() => ({}));
        if (!active || !response.ok) return;
        if (body.status === 'completed' && body.report) {
          const nextReport = body.report as AnalysisReport;
          const nextStatus: Project['status'] = qaProjectStatus(nextReport);
          setReport(nextReport);
          setDetails(current => {
            if (!current || current.jobId !== jobId) return current;
            return { ...current, status: nextStatus, updatedAt: new Date().toISOString(), errorMessage: undefined, dubbedVideoUrl: nextReport.dubbedVideoUrl || current.dubbedVideoUrl };
          });
          setProjects(current => current.map(project => project.jobId === jobId ? { ...project, status: nextStatus, updatedAt: new Date().toISOString(), issues: nextReport.findings.length, errorMessage: undefined } : project));
        } else if (body.status === 'failed') {
          const updatedAt = new Date().toISOString();
          setDetails(current => current?.jobId === jobId ? { ...current, status: 'Failed', updatedAt, errorMessage: body.error || 'QA failed.' } : current);
          setProjects(current => current.map(project => project.jobId === jobId ? { ...project, status: 'Failed', updatedAt, errorMessage: body.error || 'QA failed.' } : project));
        }
      } catch {
        // The dashboard's regular job refresh will retry if this status check fails.
      }
    };
    void refreshCurrentJob();
    const timer = window.setInterval(refreshCurrentJob, 15_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [details?.jobId, details?.status, details?.isExample, productId]);

  const visibleProjects = useMemo(() => projects.filter((p) => {
    const matchQuery = `${p.title} ${p.target} ${p.source}`.toLowerCase().includes(query.toLowerCase());
    const matchFolder = activeFolderId && activeFolderId !== ALL_VIDEOS_FOLDER_ID ? !p.isExample && p.folderId === activeFolderId : true;
    const matchMapState = !selectedMapState || languagesForIndiaState(selectedMapState).includes(p.target);
    return matchQuery && matchFolder && matchMapState;
  }), [projects, query, activeFolderId, selectedMapState]);

  useEffect(() => {
    const statusPills = Array.from(document.querySelectorAll<HTMLElement>('.project-table .status-pill'));
    const rows = Array.from(document.querySelectorAll<HTMLElement>('.project-table tbody tr.project-table-row'));
    const cleanups: (() => void)[] = [];
    for (const pill of statusPills) {
      const row = pill.closest('tr.project-table-row');
      const rowIndex = row ? rows.indexOf(row as HTMLElement) : -1;
      const project = visibleProjects[rowIndex];
      if (!project?.jobId || project.isExample) continue;

      pill.setAttribute('role', 'button');
      pill.setAttribute('tabindex', '0');
      pill.setAttribute('aria-label', `View progress for ${project.title}: ${project.status}`);
      const activate = (event: Event) => {
        event.preventDefault();
        event.stopPropagation();
        setProgressProjectId(project.jobId || null);
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        activate(event);
      };
      pill.addEventListener('click', activate);
      pill.addEventListener('keydown', onKeyDown);
      cleanups.push(() => {
        pill.removeEventListener('click', activate);
        pill.removeEventListener('keydown', onKeyDown);
      });
    }
    return () => cleanups.forEach(cleanup => cleanup());
  }, [visibleProjects]);

  const folderProjects = activeFolderId && activeFolderId !== ALL_VIDEOS_FOLDER_ID
    ? projects.filter(project => project.folderId === activeFolderId && !project.isExample)
    : projects.filter(project => !project.isExample);
  const folderProgress = useMemo(() => {
    const progressByFolder = new Map<string, FolderProgress>();
    for (const project of projects) {
      if (project.isExample || !project.folderId) continue;
      const progress = progressByFolder.get(project.folderId) || { ...emptyFolderProgress };
      progress.total++;
      if (project.dubbedAvailable) progress.dubbed++;
      if (project.status === 'Ready' || project.status === 'Mistake') progress.qaReports++;
      if (project.status === 'In progress') progress.inProgress++;
      if (project.status === 'Mistake') progress.mistakes++;
      if (project.status === 'Failed') progress.failed++;
      progressByFolder.set(project.folderId, progress);
    }
    return progressByFolder;
  }, [projects]);
  const activeFolder: ProjectFolder | null = activeFolderId === ALL_VIDEOS_FOLDER_ID
    ? { id: ALL_VIDEOS_FOLDER_ID, name: 'All videos', channel_id: productId, created_at: '', video_type: null, is_shared: false, is_owner: false }
    : folders.find(folder => folder.id === activeFolderId) || null;
  const activeFormatRequests = useMemo(() => incomingRequests.filter(request =>
    request.video_type === selectedVideoType && request.status !== 'completed' && request.status !== 'cancelled',
  ), [incomingRequests, selectedVideoType]);
  const taskCountsByDate = useMemo(() => activeFormatRequests.reduce<Record<string, number>>((counts, request) => {
    const submittedAt = Date.parse(request.created_at);
    if (!Number.isFinite(submittedAt)) return counts;
    const key = localDateKey(new Date(submittedAt));
    counts[key] = (counts[key] || 0) + 1;
    return counts;
  }, {}), [activeFormatRequests]);
  const taskMonthLabel = visibleTaskMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const taskMonthFirstWeekday = new Date(visibleTaskMonth.getFullYear(), visibleTaskMonth.getMonth(), 1).getDay();
  const taskMonthDays = new Date(visibleTaskMonth.getFullYear(), visibleTaskMonth.getMonth() + 1, 0).getDate();
  const readOnlyContext = Boolean((activeFolder && activeFolder.id !== ALL_VIDEOS_FOLDER_ID && !activeFolder.is_owner) || details?.readOnly || projects.find(project => project.jobId === projectMenuId)?.readOnly);
  useEffect(() => {
    document.body.classList.toggle('shared-folder-readonly', readOnlyContext);
    return () => document.body.classList.remove('shared-folder-readonly');
  }, [readOnlyContext]);
  const costEstimateProjects = projects.filter(project => !project.isExample && Boolean(project.folderId));
  const costEstimateRows = useMemo(() => costEstimateProjects.map(project => {
    const key = project.jobId || project.title;
    const minutes = Number(costDurations[key] || (project.sourceDurationSeconds ? (project.sourceDurationSeconds / 60).toFixed(2) : 0));
    const mode = costWorkflowModes[key] || project.workflowMode || 'sarvam';
    const dubbingInr = minutes > 0 ? (mode === 'sarvam' ? minutes * costRates.dubbingPerMinute : 0) : null;
    // Generated and existing-dub QA both transcribe two audio tracks.
    const saarasTrackCount = 2;
    const saarasInr = minutes > 0 ? minutes * costRates.speechToTextPerMinute * saarasTrackCount : null;
    const sarvamInr = minutes > 0
      ? (dubbingInr || 0) + (saarasInr || 0)
      : null;
    const geminiUsd = minutes > 0
      ? (minutes * costRates.geminiInputTokensPerMinute * costRates.geminiInputUsdPerMillion
        + minutes * costRates.geminiOutputTokensPerMinute * costRates.geminiOutputUsdPerMillion) / 1_000_000
      : null;
    return { project, key, minutes, mode, dubbingInr, saarasInr, sarvamInr, geminiUsd };
  }), [costEstimateProjects, costDurations, costWorkflowModes, costRates]);
  const costEstimateTotals = useMemo(() => costEstimateRows.reduce((totals, row) => ({
    minutes: totals.minutes + (row.sarvamInr === null ? 0 : row.minutes),
    dubbingInr: totals.dubbingInr + (row.dubbingInr || 0),
    saarasInr: totals.saarasInr + (row.saarasInr || 0),
    sarvamInr: totals.sarvamInr + (row.sarvamInr || 0),
    geminiUsd: totals.geminiUsd + (row.geminiUsd || 0),
    estimatedCount: totals.estimatedCount + (row.sarvamInr === null ? 0 : 1),
  }), { minutes: 0, dubbingInr: 0, saarasInr: 0, sarvamInr: 0, geminiUsd: 0, estimatedCount: 0 }), [costEstimateRows]);
  const folderCostEstimates = useMemo(() => folders.map(folder => {
    const rows = costEstimateRows.filter(row => row.project.folderId === folder.id);
    const totals = rows.reduce((sum, row) => ({
      dubbingInr: sum.dubbingInr + (row.dubbingInr || 0),
      saarasInr: sum.saarasInr + (row.saarasInr || 0),
      sarvamInr: sum.sarvamInr + (row.sarvamInr || 0),
      geminiUsd: sum.geminiUsd + (row.geminiUsd || 0),
      minutes: sum.minutes + (row.sarvamInr === null ? 0 : row.minutes),
      estimatedCount: sum.estimatedCount + (row.sarvamInr === null ? 0 : 1),
    }), { dubbingInr: 0, saarasInr: 0, sarvamInr: 0, geminiUsd: 0, minutes: 0, estimatedCount: 0 });
    return { folder, rows, totals };
  }), [folders, costEstimateRows]);
  const costEstimateDockRows = useMemo(() => costEstimateSelectedFolderId
    ? costEstimateRows.filter(row => row.project.folderId === costEstimateSelectedFolderId)
    : costEstimateRows, [costEstimateRows, costEstimateSelectedFolderId]);
  const costEstimateDockTotals = useMemo(() => costEstimateDockRows.reduce((sum, row) => ({
    dubbingInr: sum.dubbingInr + (row.dubbingInr || 0),
    saarasInr: sum.saarasInr + (row.saarasInr || 0),
    sarvamInr: sum.sarvamInr + (row.sarvamInr || 0),
    geminiUsd: sum.geminiUsd + (row.geminiUsd || 0),
  }), { dubbingInr: 0, saarasInr: 0, sarvamInr: 0, geminiUsd: 0 }), [costEstimateDockRows]);
  const searchFolders = useMemo(() => {
    if (activeFolderId) return [];
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const matchingFolders = folders.filter(folder => !normalizedQuery || folder.name.toLocaleLowerCase().includes(normalizedQuery));
    return matchingFolders.sort((a, b) => {
      if (!normalizedQuery) return 0;
      return Number(b.name.toLocaleLowerCase().startsWith(normalizedQuery)) - Number(a.name.toLocaleLowerCase().startsWith(normalizedQuery));
    }).slice(0, 5);
  }, [folders, query, activeFolderId]);
  const searchProjects = useMemo(() => {
    if (!activeFolderId) return [];
    const normalizedQuery = query.trim().toLocaleLowerCase();
    const matchingProjects = projects.filter(project => !project.isExample && project.folderId === activeFolderId
      && (!normalizedQuery || `${project.title} ${project.target} ${project.source} ${project.status} ${folders.find(folder => folder.id === project.folderId)?.name || ''}`.toLocaleLowerCase().includes(normalizedQuery)));
    return matchingProjects.sort((a, b) => {
      if (!normalizedQuery) return 0;
      const aStarts = a.title.toLocaleLowerCase().startsWith(normalizedQuery);
      const bStarts = b.title.toLocaleLowerCase().startsWith(normalizedQuery);
      return Number(bStarts) - Number(aStarts);
    }).slice(0, 8);
  }, [projects, folders, query, activeFolderId]);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && searchOpen) {
        event.preventDefault();
        closeSpotlight();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        openSpotlight();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [searchOpen, spotlightClosing]);

  function openSearchProject(project: Project) {
    closeSpotlight();
    setReportPage(false);
    if (project.isExample) {
      setNotice('This is a shared sample project. No video or QA report is attached.');
      return;
    }
    setProjectMenuId(null);
    setReport(null);
    setDetails(project);
  }

  function openSearchFolder(folder: ProjectFolder) {
    closeSpotlight();
    setActiveFolderId(folder.id);
    setActiveTab('All projects');
  }

  function openFirstSearchResult() {
    if (searchFolders[0]) openSearchFolder(searchFolders[0]);
    else if (searchProjects[0]) openSearchProject(searchProjects[0]);
  }

  const stateFolderProjects = selectedMapState
    ? folderProjects.filter(project => languagesForIndiaState(selectedMapState).includes(project.target))
    : folderProjects;
  const latestFindingProject = stateFolderProjects.find(project => project.issues > 0 && project.jobId)
    ?? stateFolderProjects.find(project => project.status === 'Ready' && project.jobId)
    ?? stateFolderProjects.find(project => project.jobId)
    ?? null;
  const displayedLatestReport = latestReport && (!selectedMapState || languagesForIndiaState(selectedMapState).includes(latestReport.targetLanguage)) ? latestReport : null;

  useEffect(() => {
    if (!latestFindingProject?.jobId) {
      setLatestReport(null);
      return;
    }
    let active = true;
    setLatestReport(null);
    fetch(withChannelId(`/api/jobs/${encodeURIComponent(latestFindingProject.jobId)}`, productId), { cache: 'no-store' })
      .then(async response => ({ response, body: await response.json().catch(() => ({})) }))
      .then(({ response, body }) => {
        if (active && response.ok && body.report) setLatestReport(body.report as AnalysisReport);
      })
      .catch(() => { /* Keep the flag count visible if the report is temporarily unavailable. */ });
    return () => { active = false; };
  }, [latestFindingProject?.jobId, productId]);

  useEffect(() => {
    if (!activeFolderId) return;
    const oldProjects = projects.filter(project => project.folderId === activeFolderId
      && project.jobId
      && project.status !== 'In progress'
      && project.title !== `${project.source} to ${project.target}`
      && !autoRenamedProjectIds.current.has(project.jobId));
    for (const project of oldProjects) {
      const jobId = project.jobId!;
      const projectName = `${project.source} to ${project.target}`;
      autoRenamedProjectIds.current.add(jobId);
      void fetch(withChannelId(`/api/jobs/${encodeURIComponent(jobId)}`, productId), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectName }),
      }).then(async response => {
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || 'Could not update the video name.');
        setProjects(current => current.map(item => item.jobId === jobId ? { ...item, title: projectName, initials: projectName.slice(0, 2).toUpperCase() } : item));
        setDetails(current => current?.jobId === jobId ? { ...current, title: projectName, initials: projectName.slice(0, 2).toUpperCase() } : current);
        setReport(current => current?.project === project.title ? { ...current, project: projectName } : current);
        setLatestReport(current => current?.project === project.title ? { ...current, project: projectName } : current);
      }).catch(() => {
        autoRenamedProjectIds.current.delete(jobId);
      });
    }
  }, [activeFolderId, productId, projects]);

  const audioReviewEvidence = report?.audioReviewEngine && report.audioReviewChunkCount
    ? `Gemini (${report.audioReviewEngine}) reviewed ${report.audioReviewChunkCount} audio segment${report.audioReviewChunkCount === 1 ? '' : 's'}.`
    : 'Gemini audio-review verification details are missing from this report.';
  const transcriptReviewEvidence = report?.semanticReviewEngine && report.transcriptReviewChunkCount
    ? `${report.semanticReviewEngine} reviewed ${report.transcriptReviewChunkCount} transcript passage${report.transcriptReviewChunkCount === 1 ? '' : 's'}.`
    : '';
  const videoReviewEvidence = report?.videoReviewCompleted
    ? `Local dubbed-video scan completed${report.videoReviewFindingCount ? ` with ${report.videoReviewFindingCount} possible freeze/black-screen finding${report.videoReviewFindingCount === 1 ? '' : 's'}` : ' with no long freeze or black-screen flags'}.`
    : 'Dubbed-video scan unavailable.';
  const lowConfidenceReviewNote = report?.reviewCoverageWarnings?.find(warning => warning === LOW_CONFIDENCE_NO_FINDINGS_WARNING);
  const audioReviewSummary = !report?.audioReviewCompleted
    ? `${transcriptReviewEvidence ? `${transcriptReviewEvidence} ` : ''}Audio review unavailable. ${videoReviewEvidence}`
    : !isQaReviewComplete(report)
      ? `${audioReviewEvidence}${transcriptReviewEvidence ? ` ${transcriptReviewEvidence}` : ''} ${videoReviewEvidence} Required review stage failed: ${report.transcriptCrossCheckError || report.reviewCoverageWarnings?.join(' ') || 'The transcript comparison or timing coverage did not complete.'}`
      : (report.audioReviewFindingCount ?? 0) > 0
        ? `${audioReviewEvidence}${transcriptReviewEvidence ? ` ${transcriptReviewEvidence}` : ''} ${videoReviewEvidence} ${report.audioReviewFindingCount} audio finding${report.audioReviewFindingCount === 1 ? '' : 's'}; check the timestamps below.`
        : report.findings.some(finding => finding.evidenceStatus === 'transcript-only')
          ? `${audioReviewEvidence}${transcriptReviewEvidence ? ` ${transcriptReviewEvidence}` : ''} ${videoReviewEvidence} No direct audio findings; transcript flags are unconfirmed.`
          : `${audioReviewEvidence}${transcriptReviewEvidence ? ` ${transcriptReviewEvidence}` : ''} ${videoReviewEvidence} No audio mismatches were flagged. This does not prove the dub is error-free; listen to both tracks before approval.${lowConfidenceReviewNote ? ` Review note: ${lowConfidenceReviewNote}` : ''}`;

  async function retrySavedDubQa(project: Project) {
    if (project.readOnly) { setNotice('Shared projects are read-only.'); return; }
    if (!project.jobId || retryingQaJobId) return;
    setRetryingQaJobId(project.jobId);
    try {
      const response = await fetch(withChannelId(`/api/jobs/${encodeURIComponent(project.jobId)}/retry`, productId), { method: 'POST' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not retry QA.');
      const nextRunId = String(body.runId || project.jobId);
      const updated = { ...project, jobId: nextRunId, status: 'In progress' as const, errorMessage: undefined, dubbedAvailable: true };
      setProjects(current => current.map(item => item.jobId === project.jobId ? updated : item));
      setDetails(current => current && current.jobId === project.jobId ? updated : current);
      setNotice('Re-running QA with your saved dub and Saaras transcripts. Sarvam will not dub or transcribe the videos again.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not retry QA.');
    } finally {
      setRetryingQaJobId(null);
    }
  }

  async function downloadProjectDub(project: Project) {
    if (!project.jobId || downloadingProjectId) return;
    setDownloadingProjectId(project.jobId);
    try {
      let mediaUrl = project.dubbedVideoUrl || '';
      if (!mediaUrl) {
        const response = await fetch(withChannelId(`/api/jobs/${encodeURIComponent(project.jobId)}`, productId), { cache: 'no-store' });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || 'Could not load the dubbed video.');
        mediaUrl = body.dubbedVideoUrl || body.report?.dubbedVideoUrl || '';
      }
      if (!mediaUrl) throw new Error('The dubbed video is not available yet.');
      const anchor = document.createElement('a');
      anchor.href = mediaUrl;
      anchor.download = `${project.title.replace(/[^\w-]+/g, '-')}-${project.target.toLowerCase()}-dub.mp4`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not download the dubbed video.');
    } finally {
      setDownloadingProjectId(null);
    }
  }

  function openCostEstimator(folderId: string | null, triggerElement?: HTMLElement | null) {
    if (folderId === ALL_VIDEOS_FOLDER_ID) folderId = null;
    const trigger = (triggerElement || costEstimateButtonRef.current)?.getBoundingClientRect();
    const panelWidth = Math.min(790, window.innerWidth - 40);
    const panelHeight = Math.min(620, window.innerHeight - 40);
    const panelLeft = (window.innerWidth - panelWidth) / 2;
    const panelTop = (window.innerHeight - panelHeight) / 2;
    if (trigger) setCostDockOrigin({ x: trigger.left + trigger.width / 2 - panelLeft, y: trigger.top + trigger.height / 2 - panelTop });
    const storageKey = 'satvic-cost-estimate:all-projects';
    let savedDurations: Record<string, string> = {};
    try { savedDurations = JSON.parse(localStorage.getItem(storageKey) || '{}') as Record<string, string>; } catch { savedDurations = {}; }
    setCostDurations(current => {
      const next = { ...current };
      for (const project of costEstimateProjects) {
        const key = project.jobId || project.title;
        next[key] = savedDurations[key] ?? current[key] ?? (project.sourceDurationSeconds ? (project.sourceDurationSeconds / 60).toFixed(2) : '');
      }
      return next;
    });
    setCostWorkflowModes(current => {
      const next = { ...current };
      for (const project of costEstimateProjects) {
        const key = project.jobId || project.title;
        next[key] ||= project.workflowMode || 'sarvam';
      }
      return next;
    });
    setCostEstimateSelectedFolderId(folderId);
    setCostEstimateClosing(false);
    setCostEstimateOpen(true);
  }

  function closeCostEstimator() {
    if (costEstimateClosing) return;
    setCostEstimateClosing(true);
    window.setTimeout(() => {
      setCostEstimateOpen(false);
      setCostEstimateClosing(false);
      costEstimateButtonRef.current?.focus();
    }, 320);
  }

  function updateCostDuration(projectKey: string, value: string, folderId: string | null = null) {
    setCostDurations(current => {
      const next = { ...current, [projectKey]: value };
      try { localStorage.setItem('satvic-cost-estimate:all-projects', JSON.stringify(next)); } catch { /* Estimates remain usable for this session. */ }
      return next;
    });
  }

  async function refreshCostEstimateDurations() {
    if (costRefreshBusy) return;
    setCostRefreshBusy(true);
    try {
      const response = await fetch(withChannelId('/api/jobs', productId), { cache: 'no-store' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not refresh project details.');
      const jobs = (body.jobs || []) as Array<{ id: string; run_id: string | null; original_video_url?: string | null }>;
      const jobsById = new Map(jobs.map(job => [job.id, job]));
      const sources = costEstimateDockRows.map(row => row.project).map(project => {
        const key = project.jobId || project.title;
        const job = jobsById.get(key);
        return { project, key, url: job?.original_video_url || project.originalVideoUrl || null };
      });
      setProjects(current => current.map(project => {
        const fresh = jobsById.get(project.jobId || '');
        return fresh ? { ...project, originalVideoUrl: fresh.original_video_url || null } : project;
      }));

      const durations: Record<string, string> = {};
      let nextSource = 0;
      let refreshedCount = 0;
      const worker = async () => {
        while (nextSource < sources.length) {
          const source = sources[nextSource++];
          const seconds = source.url ? await readRemoteMediaDuration(source.url) : 0;
          const discoveredDuration = seconds > 0 ? seconds : source.project.sourceDurationSeconds || 0;
          if (discoveredDuration > 0) {
            durations[source.key] = (discoveredDuration / 60).toFixed(2);
            refreshedCount += 1;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, sources.length) }, () => worker()));
      setCostDurations(current => {
        const next = { ...current, ...durations };
        try { localStorage.setItem('satvic-cost-estimate:all-projects', JSON.stringify(next)); } catch { /* Keep refreshed values available for this session. */ }
        return next;
      });
      setProjects(current => current.map(project => {
        const minutes = durations[project.jobId || project.title];
        return minutes ? { ...project, sourceDurationSeconds: Number(minutes) * 60 } : project;
      }));
      setNotice(`Refreshed video duration for ${refreshedCount} of ${sources.length} projects.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not refresh project details.');
    } finally {
      setCostRefreshBusy(false);
    }
  }

  function toggleProjectMenu(event: React.MouseEvent<HTMLButtonElement>, projectId: string) {
    if (!projectId) return;
    if (projectMenuId === projectId) {
      setProjectMenuId(null);
      setProjectMenuPosition(null);
      return;
    }
    const button = event.currentTarget.getBoundingClientRect();
    const menuHeight = 148;
    const menuTop = button.bottom + menuHeight + 8 > window.innerHeight
      ? Math.max(8, button.top - menuHeight - 4)
      : button.bottom + 4;
    setProjectMenuPosition({ top: menuTop, left: Math.max(8, Math.min(button.right - 220, window.innerWidth - 228)) });
    setDeleteConfirmId(null);
    setProjectMenuId(projectId);
  }

  useEffect(() => {
    if (!costEstimateOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') closeCostEstimator(); };
    window.addEventListener('keydown', onKeyDown);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener('keydown', onKeyDown); };
  }, [costEstimateOpen]);

  useEffect(() => {
    if (!costEstimatePage && !costEstimateOpen) return;
    let active = true;
    setExchangeRateLoading(true);
    fetch('/api/cost-estimate/exchange-rate', { cache: 'no-store' })
      .then(async response => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error || 'Exchange rate unavailable.');
        return payload as { rate: number; time: string };
      })
      .then(payload => {
        if (!active || !Number.isFinite(payload.rate)) return;
        setUsdInrRate(payload.rate);
        setExchangeRateDate(payload.time);
      })
      .catch(() => {
        if (!active) return;
        setUsdInrRate(null);
        setExchangeRateDate(null);
      })
      .finally(() => { if (active) setExchangeRateLoading(false); });
    return () => { active = false; };
  }, [costEstimatePage, costEstimateOpen]);

  useEffect(() => {
    if (!projectMenuId) return;
    const closeOnOutsidePress = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.project-actions-menu, .row-more')) return;
      setProjectMenuId(null);
      setProjectMenuPosition(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setProjectMenuId(null);
      setProjectMenuPosition(null);
    };
    document.addEventListener('pointerdown', closeOnOutsidePress);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePress);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [projectMenuId]);

  useEffect(() => {
    const saved: Record<string, string> = {};
    for (const projectId of ['all-projects', ...folders.map(folder => folder.id)]) {
      try {
        Object.assign(saved, JSON.parse(localStorage.getItem(`satvic-cost-estimate:${projectId}`) || '{}'));
      } catch { /* Ignore invalid browser-saved estimates. */ }
    }
    setCostDurations(current => ({ ...saved, ...current }));
  }, [folders]);

  useEffect(() => {
    const requestedFolderId = new URLSearchParams(window.location.search).get('assignFolderId');
    const requestedFolder = requestedFolderId ? folders.find(folder => folder.id === requestedFolderId && !folder.video_type) : null;
    if (requestedFolder) {
      setFolderTypeAssignmentId(requestedFolder.id);
    }
  }, [folders]);

  async function closeNewProjectModal() {
    if (cancelingSpeakerCheck) return;
    if (preparedOriginalB2Key) {
      speakerCancellationRequestedRef.current = true;
      speakerDetectionAbortRef.current?.abort();
      setCancelingSpeakerCheck(true);
      try {
        const response = await fetch(withChannelId('/api/jobs/speakers/cancel', productId), {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ originalB2Key: preparedOriginalB2Key, channelId: productId }),
        });
        const body = await readApiJson(response);
        if (!response.ok) throw new Error(body.error || 'Could not remove the temporary source upload.');
      } catch (error) {
        setNotice(error instanceof Error ? `Speaker check cancelled, but the temporary upload could not be deleted: ${error.message}` : 'Speaker check cancelled, but the temporary upload could not be deleted.');
        return;
      } finally {
        setCancelingSpeakerCheck(false);
      }
      setNotice('Speaker check cancelled. The temporary source upload was deleted from Backblaze B2.');
    }
    setModal(false);
    setOriginalFile(null);
    setDubbedFile(null);
    setPreflight(null);
    setSpeakerCount('');
    setSpeakerCountSource('');
    setPreparedOriginalB2Key(null);
    setSpeakerDetection(null);
    setSpeakerDetectionAttempted(false);
    setSpeakerDetectionError('');
    speakerCancellationRequestedRef.current = false;
  }

  function chooseSpeakerEstimate(provider: 'Deepgram', result: SpeakerProviderResult) {
    setSpeakerCount(String(result.speakerCount));
    setSpeakerCountSource(provider);
  }

  const canCancelSpeakerCheck = Boolean(preparedOriginalB2Key)
    && (!busy || /speaker|diariz/i.test(analysisProgress.stage));

  async function runAnalysis(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanProjectName = projectName.trim();
    if (!cleanProjectName) { setNotice('Enter a project name to continue.'); return; }
    if (!originalFile || (generationMode === 'existing' && !dubbedFile)) { setNotice(generationMode === 'sarvam' ? 'Select the original video to send to Sarvam.' : 'Select both the original and dubbed video to start QA.'); return; }
    if (generationMode === 'sarvam' && (!targetLanguages.length || targetLanguages.some(language => language === source))) { setNotice('Choose at least one target language different from the source language.'); return; }
    const parsedSpeakerCount = Number(speakerCount);
    const validSpeakerCount = Number.isSafeInteger(parsedSpeakerCount) && parsedSpeakerCount >= 1;
    if (generationMode === 'sarvam' && speakerCount.trim() && !validSpeakerCount) { setNotice('Enter a whole number of speakers (at least 1).'); return; }
    if (generationMode === 'sarvam' && speakerDetectionAttempted && !validSpeakerCount) { setNotice('Choose the Deepgram result or enter a whole number of speakers manually.'); return; }
    const fingerprint = `${generationMode}:${originalFile.name}:${originalFile.size}:${dubbedFile?.name || ''}:${dubbedFile?.size || 0}:${source}:${generationMode === 'sarvam' ? targetLanguages.join(',') : target}`;
    if (!preflight || preflight.fingerprint !== fingerprint) {
      setBusy(true);
      setCheckingReadiness(true);
      try {
        const [originalDuration, dubDuration] = await Promise.all([readMediaDuration(originalFile), generationMode === 'existing' && dubbedFile ? readMediaDuration(dubbedFile) : Promise.resolve(0)]);
        const longest = Math.max(originalDuration, dubDuration);
        if (!longest) throw new Error('Could not read the media duration, so the QA size limit cannot be checked. Try MP4, MOV, MP3 or WAV with a readable duration. No upload or provider job was started.');
        if (longest > 0) setEstimatedRange({ min: Math.max(60, Math.round(longest * 0.45 + 45)), max: Math.max(180, Math.round(longest * 1.7 + 120)) });
        const response = await fetch(withChannelId('/api/jobs/preflight', productId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'inspect', mode: generationMode, channelId: productId, originalBytes: originalFile.size, dubbedBytes: dubbedFile?.size || 0, targetCount: generationMode === 'sarvam' ? targetLanguages.length : 1, durationSeconds: longest }) });
        const body = await readApiJson(response);
        if (!response.ok) throw new Error(body.error || 'Preflight could not confirm that this job is ready.');
        setPreflight({ fingerprint, geminiModel: body.geminiModel, cleanupNeeded: body.cleanupNeeded, storage: body.storage, limitations: body.limitations, durationSeconds: longest });
      } catch (error) {
        setNotice(error instanceof Error ? error.message : 'Preflight failed. No video was uploaded and no dubbing job was started.');
      } finally { setBusy(false); setCheckingReadiness(false); }
      return;
    }
    const measuredDurationSeconds = preflight?.durationSeconds || 0;
    const progressId = crypto.randomUUID();
    const startedAt = Date.now();
    setBusy(true);
    setAnalysisProgress({ stage: generationMode === 'sarvam' ? 'Preparing Deepgram speaker detection' : 'Uploading videos to the local analyzer', percent: 3, status: 'processing', startedAt });
    setElapsedSeconds(0);
    const elapsedTimer = window.setInterval(() => setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000)), 1000);
    let polling = true;
    let pollInFlight = false;
    const pollTimer = window.setInterval(async () => {
      if (!polling || pollInFlight) return;
      pollInFlight = true;
      try {
        const response = await fetch(`/api/analyze/progress?id=${encodeURIComponent(progressId)}&t=${Date.now()}`, { cache: 'no-store' });
        if (response.ok) {
          const update = await response.json();
          setAnalysisProgress({ stage: update.stage, percent: update.percent, status: update.status, startedAt: update.startedAt || startedAt });
        }
      } catch { /* The main analysis request remains authoritative. */ }
      finally { pollInFlight = false; }
    }, 5000);
    let finalDub = dubbedFile;
    try {
      if (generationMode === 'sarvam') {
        let sourceB2Key = preparedOriginalB2Key;
        if (!sourceB2Key || preflight.cleanupNeeded) {
          setAnalysisProgress({ stage: 'Preparing storage and checking capacity', percent: 2, status: 'processing', startedAt });
          const prepareResponse = await fetch(withChannelId('/api/jobs/preflight', productId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'prepare', mode: generationMode, channelId: productId, originalBytes: originalFile.size, dubbedBytes: 0, targetCount: targetLanguages.length }) });
          const prepareBody = await readApiJson(prepareResponse);
          if (!prepareResponse.ok) throw new Error(prepareBody.error || 'Storage preparation failed. No AI job was started.');
          if (prepareBody.cleanup) setNotice(prepareBody.cleanup);
          setPreflight(current => current ? { ...current, cleanupNeeded: false, storage: prepareBody.storage ?? current.storage } : current);
        }
        if (!sourceB2Key) {
          setAnalysisProgress({ stage: 'Uploading source for speaker detection', percent: 4, status: 'processing', startedAt });
          sourceB2Key = await uploadFileToB2(originalFile, productId, percentage => setAnalysisProgress({ stage: 'Uploading source video', percent: Math.max(4, Math.round(4 + percentage * 0.34)), status: 'processing', startedAt }));
          setPreparedOriginalB2Key(sourceB2Key);
        }
        if (!sourceB2Key) throw new Error('The prepared source video is unavailable. Upload it again before continuing.');
        if (!speakerDetectionAttempted && (source === 'Auto-detect' || !deepgramSpeakerLanguages.has(source))) {
          setSpeakerDetectionAttempted(true);
          setSpeakerDetectionError(source === 'Auto-detect'
            ? 'Auto-detect identifies the language inside Sarvam, so Deepgram cannot select a language-specific speaker model before dubbing.'
            : `Deepgram speaker detection is not configured for ${source}.`);
          return;
        }
        if (!speakerDetectionAttempted) {
          setAnalysisProgress({ stage: 'Deepgram diarizing source audio', percent: 38, status: 'processing', startedAt });
          const controller = new AbortController();
          speakerDetectionAbortRef.current = controller;
          speakerCancellationRequestedRef.current = false;
          try {
            const detectionResponse = await fetch(withChannelId('/api/jobs/speakers', productId), {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ originalB2Key: sourceB2Key, sourceLanguage: source, channelId: productId }),
              signal: controller.signal,
            });
            const detectionBody = await readApiJson(detectionResponse);
            if (!detectionResponse.ok) throw new Error(detectionBody.error || 'Speaker diarization could not be completed.');
            const result = detectionBody as SpeakerDetection;
            setSpeakerDetection(result);
            setSpeakerDetectionError('');
            setSpeakerDetectionAttempted(true);
            setNotice(result.deepgram.result
              ? 'Deepgram speaker detection finished. Choose its estimate or enter the speaker count manually.'
              : 'Deepgram did not return a speaker estimate. Enter the speaker count manually.');
          } catch (error) {
            if (speakerCancellationRequestedRef.current) return;
            const message = error instanceof Error ? error.message : 'Deepgram speaker detection failed.';
            setSpeakerDetectionAttempted(true);
            setSpeakerDetectionError(message);
            throw error;
          } finally {
            if (speakerDetectionAbortRef.current === controller) speakerDetectionAbortRef.current = null;
          }
          return;
        }
        setPreflight(null);
        setAnalysisProgress({ stage: 'Handing job to the server workflow', percent: 38, status: 'processing', startedAt });
        const startResponse = await fetch(withChannelId('/api/jobs/start', productId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ originalB2Key: sourceB2Key, originalName: originalFile.name, sourceLanguage: source, targetLanguages, projectName: cleanProjectName, folderId: projectFolderId || null, videoType: workflowVideoType || selectedVideoType, numSpeakers: parsedSpeakerCount, channelId: productId }) });
        const startBody = await readApiJson(startResponse);
        if (!startResponse.ok) throw new Error(startBody.error || 'Could not start the server-side dubbing job.');
        const title = cleanProjectName;
        const createdAt = new Date().toISOString();
        const projects: Project[] = (startBody.projects as Array<{ jobId: string; targetLanguage: string }>).map(job => ({ title, source, target: job.targetLanguage, status: 'In progress', issues: 0, date: 'Just now', createdAt, updatedAt: createdAt, videoType: workflowVideoType || selectedVideoType, color: 'lilac', initials: title.slice(0, 2).toUpperCase(), jobId: job.jobId, folderId: projectFolderId || undefined, workflowMode: 'sarvam', workflowStage: 'sending_to_sarvam', voiceReviewCompleted: false, transcriptReviewCompleted: false, emailNotificationsEnabled: Boolean(startBody.emailNotificationsEnabled), notificationEmail: String(startBody.notificationEmail || ''), sourceDurationSeconds: measuredDurationSeconds || undefined }));
        if (measuredDurationSeconds) projects.forEach(project => updateCostDuration(project.jobId || title, (measuredDurationSeconds / 60).toFixed(2), projectFolderId || null));
        setProjects(previous => [...projects, ...previous]);
        setModal(false); setOriginalFile(null); setDubbedFile(null); setProjectName(''); setSpeakerCount(''); setSpeakerCountSource(''); setPreparedOriginalB2Key(null); setSpeakerDetection(null); setSpeakerDetectionAttempted(false); setSpeakerDetectionError('');
        const backgroundLocation = startBody.runsOnVercel
          ? 'The job runs on Vercel, so you can close this browser or turn off your computer.'
          : 'This is a local run, so keep this computer and the development server running.';
        setNotice(startBody.emailNotificationsEnabled
          ? `Job started. ${backgroundLocation} We will email ${startBody.notificationEmail} when it completes or fails.`
          : `Job started. ${backgroundLocation} Reopen this dashboard later for the result. Configure Gmail app-password settings to receive start, success, and failure emails.`);
        window.setTimeout(() => setNotice(''), 12000);
        return;
      }
      setAnalysisProgress({ stage: 'Preparing storage and checking capacity again', percent: 2, status: 'processing', startedAt });
      const prepareResponse = await fetch(withChannelId('/api/jobs/preflight', productId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'prepare', mode: generationMode, channelId: productId, originalBytes: originalFile.size, dubbedBytes: dubbedFile?.size || 0 }) });
      const prepareBody = await readApiJson(prepareResponse);
      if (!prepareResponse.ok) throw new Error(prepareBody.error || 'Storage preparation failed. No AI job was started.');
      if (prepareBody.cleanup) setNotice(prepareBody.cleanup);
      setPreflight(null);
      if (!finalDub) throw new Error('No dubbed media is available for QA.');
      setAnalysisProgress({ stage: 'Uploading both video tracks to Backblaze B2', percent: 8, status: 'processing', startedAt });
      const uploadPercentages = { original: 0, dubbed: 0 };
      const reportUploadProgress = (track: 'original' | 'dubbed', percentage: number) => {
        uploadPercentages[track] = percentage;
        const combined = Math.round((uploadPercentages.original + uploadPercentages.dubbed) / 2);
        setAnalysisProgress({ stage: 'Uploading both video tracks', percent: Math.max(8, Math.round(8 + combined * 0.3)), status: 'processing', startedAt });
      };
      const [originalB2Key, dubbedB2Key] = await Promise.all([
        uploadFileToB2(originalFile, productId, percentage => reportUploadProgress('original', percentage)),
        uploadFileToB2(finalDub, productId, percentage => reportUploadProgress('dubbed', percentage)),
      ]);
      const title = cleanProjectName;
      const jobResponse = await fetch(withChannelId('/api/jobs/manual', productId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ originalB2Key, dubbedB2Key, originalName: originalFile.name, sourceLanguage: source, targetLanguage: target, projectName: title, folderId: projectFolderId || null, videoType: workflowVideoType || selectedVideoType, channelId: productId }) });
      const jobBody = await readApiJson(jobResponse);
      if (!jobResponse.ok) throw new Error(jobBody.error || 'Could not save this analysis to your history.');
      setAnalysisProgress({ stage: 'Transcribing and comparing both audio tracks', percent: 38, status: 'processing', startedAt });
      const response = await fetch(withChannelId('/api/analyze', productId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ originalB2Key, dubbedB2Key, originalName: originalFile.name, sourceLanguage: source, targetLanguage: target, projectName: title, historyJobId: jobBody.jobId, progressId, channelId: productId }) });
      const body = await readApiJson(response);
      if (!response.ok) throw new Error(body.error || 'Analysis failed.');
      const result = body as AnalysisReport;
      result.originalVideoUrl = withChannelId(`/api/jobs/${encodeURIComponent(jobBody.jobId)}/b2/media?track=source`, productId);
      result.dubbedVideoUrl = withChannelId(`/api/jobs/${encodeURIComponent(jobBody.jobId)}/b2/media?track=dub`, productId);
      result.generatedBySarvam = false;
      const createdAt = new Date().toISOString();
      const project: Project = { title: result.project || title, source, target, status: qaProjectStatus(result), issues: result.findings.length, date: 'Just now', createdAt, updatedAt: createdAt, videoType: workflowVideoType || selectedVideoType, color: 'lilac', initials: title.slice(0, 2).toUpperCase(), jobId: jobBody.jobId, folderId: projectFolderId || undefined, workflowMode: 'review', sourceDurationSeconds: measuredDurationSeconds || undefined };
      if (measuredDurationSeconds) updateCostDuration(project.jobId || title, (measuredDurationSeconds / 60).toFixed(2), projectFolderId || null);
      setReport(result); setLatestReport(result); setProjects((prev) => [project, ...prev]); setDetails(project);
      setModal(false); setOriginalFile(null); setDubbedFile(null); setProjectName(''); setNotice('AI listened to both audio tracks. Open the report for timestamped findings.');
      window.setTimeout(() => setNotice(''), 4500);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Analysis failed. Check your API setup and try again.');
    } finally {
      polling = false;
      window.clearInterval(pollTimer);
      window.clearInterval(elapsedTimer);
      setBusy(false);
    }
  }

  function exportReport() {
    if (!report) { setNotice('Run a real analysis before exporting a report.'); return; }
    const { originalVideoUrl, dubbedVideoUrl, ...exportable } = report;
    const blob = new Blob([JSON.stringify(exportable, null, 2)], { type: 'application/json' }); const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url; a.download = `${report.project.replace(/[^\w-]+/g, '-')}-qa-report.json`; a.click(); URL.revokeObjectURL(url); setNotice('Analysis report downloaded as JSON.'); window.setTimeout(() => setNotice(''), 3500);
  }

  async function createFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = folderName.trim();
    if (!name || folderSaving) return;
    setFolderSaving(true);
    setFolderError('');
    try {
      if (!folderVideoType) throw new Error('Choose Short-form or Long-form for this folder.');
      const response = await fetch(withChannelId('/api/folders', productId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, videoType: folderVideoType }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not create this folder.');
      const folder = body.folder as ProjectFolder;
      setFolders(current => [folder, ...current.filter(item => item.id !== folder.id)]);
      setActiveFolderId(folder.id);
      setProjectFolderId(folder.id);
      setFolderName('');
      setFolderDialogOpen(false);
      setNotice(`Folder “${folder.name}” created.`);
    } catch (error) {
      setFolderError(error instanceof Error ? error.message : 'Could not create this folder.');
    } finally {
      setFolderSaving(false);
    }
  }

  async function assignFolderVideoType(videoType: VideoFormType) {
    if (!folderTypeAssignmentId || folderTypeAssignmentSaving) return;
    setFolderTypeAssignmentSaving(true);
    try {
      const response = await fetch(withChannelId('/api/folders', productId), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folderId: folderTypeAssignmentId, videoType }) });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not assign this folder.');
      const updated = body.folder as ProjectFolder;
      setFolders(current => current.map(folder => folder.id === updated.id ? updated : folder));
      setFolderTypeAssignmentId(null);
      setNotice(`${updated.name} added to ${videoType === 'short' ? 'Short-form (Shorts)' : 'Long-form'}.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not assign this folder.');
    } finally {
      setFolderTypeAssignmentSaving(false);
    }
  }

  async function renameActiveFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const folderId = activeFolderId;
    const name = renameFolderName.trim();
    if (!folderId || !name || renameFolderSaving) return;
    setRenameFolderSaving(true);
    setRenameFolderError('');
    try {
      const response = await fetch(withChannelId('/api/folders', productId), {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folderId, name }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not rename this folder.');
      const updatedFolder = body.folder as ProjectFolder;
      setFolders(current => current.map(folder => folder.id === folderId ? updatedFolder : folder));
      setRenameFolderOpen(false);
      setNotice(`Folder renamed to “${updatedFolder.name}”.`);
    } catch (error) {
      setRenameFolderError(error instanceof Error ? error.message : 'Could not rename this folder.');
    } finally {
      setRenameFolderSaving(false);
    }
  }

  async function toggleActiveFolderSharing() {
    const folder = folders.find(item => item.id === activeFolderId);
    if (!folder?.is_owner || sharingFolderId) return;
    setSharingFolderId(folder.id);
    try {
      const response = await fetch(withChannelId('/api/folders', productId), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ folderId: folder.id, isShared: !folder.is_shared }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not change this folder’s sharing setting.');
      const updatedFolder = body.folder as ProjectFolder;
      setFolders(current => current.map(item => item.id === folder.id ? updatedFolder : item));
      setNotice(updatedFolder.is_shared ? 'This project is now shared with everyone in Satvic Studio.' : 'This project is no longer shared with everyone.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not change this folder’s sharing setting.');
    } finally {
      setSharingFolderId(null);
    }
  }

  async function deleteActiveFolder() {
    const folderId = activeFolderId;
    if (!folderId || deletingFolderId) return;
    setDeletingFolderId(folderId);
    try {
      const response = await fetch(withChannelId('/api/folders', productId), {
        method: 'DELETE',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ folderId }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not delete this folder.');
      setFolders(current => current.filter(folder => folder.id !== folderId));
      setProjects(current => current.map(project => project.folderId === folderId ? { ...project, folderId: undefined } : project));
      setActiveFolderId(null);
      setActiveTab('All projects');
      setFolderDeleteConfirmOpen(false);
      setNotice('Folder deleted. Its videos are back in Projects.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not delete this folder.');
    } finally {
      setDeletingFolderId(null);
    }
  }

  async function moveProjectToFolder(project: Project, folderId: string) {
    if (project.readOnly) { setNotice('Shared projects are read-only.'); return; }
    if (!project.jobId || movingProjectId === project.jobId) return;
    if (folderId && !folders.find(folder => folder.id === folderId)?.is_owner && !folders.find(folder => folder.id === folderId)?.is_shared) {
      setNotice('Choose a folder you own or one shared with you.');
      return;
    }
    const nextFolderId = folderId || null;
    if ((project.folderId || null) === nextFolderId) return;
    setMovingProjectId(project.jobId);
    try {
      const response = await fetch(withChannelId(`/api/jobs/${encodeURIComponent(project.jobId)}`, productId), {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ folderId: nextFolderId }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not move this project.');
      setProjects(current => current.map(item => item.jobId === project.jobId ? { ...item, folderId: nextFolderId || undefined } : item));
      setDetails(current => current && current.jobId === project.jobId ? { ...current, folderId: nextFolderId || undefined } : current);
      setProjectMenuId(null);
      setNotice(nextFolderId ? `Moved to ${folders.find(folder => folder.id === nextFolderId)?.name || 'folder'}.` : 'Removed from folder.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not move this project.');
    } finally {
      setMovingProjectId(null);
    }
  }

  async function toggleProjectReviewed(project: Project) {
    if (project.readOnly) { setNotice('Shared projects are read-only.'); return; }
    if (!project.jobId || project.status === 'In progress' || reviewingProjectId === project.jobId) return;
    const jobId = project.jobId;
    const reviewed = !project.reviewed;
    setReviewingProjectId(jobId);
    try {
      const response = await fetch(withChannelId(`/api/jobs/${encodeURIComponent(jobId)}`, productId), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ userReviewed: reviewed }),
      });
      const body = await readApiJson(response);
      if (!response.ok) throw new Error(body.error || 'Could not update this project’s review status.');
      setProjects(current => current.map(item => item.jobId === jobId ? { ...item, reviewed } : item));
      setDetails(current => current && current.jobId === jobId ? { ...current, reviewed } : current);
      setProjectMenuId(null);
      setNotice(reviewed ? `Marked “${project.title}” as ready.` : `Removed the ready status from “${project.title}”.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not update this project’s review status.');
    } finally {
      setReviewingProjectId(null);
    }
  }

  async function archiveFullReportToB2() {
    setArchiveMenuOpen(false);
    if (details?.readOnly) { setNotice('Shared projects are read-only.'); return; }
    const jobId = details?.jobId;
    if (!jobId || !report?.dubbedVideoUrl) { setNotice('There is no completed dubbed output to archive.'); return; }
    if (!b2Configured) { setNotice('Backblaze B2 is not configured on this deployment. Add its credentials to the server environment and redeploy.'); return; }
    if (!window.confirm('Archive the complete QA report, source video, and dubbed video in private Backblaze B2? After all three objects and their keys are saved, Satvic Studio will delete their Vercel Blob copies.')) return;
    setArchiveBusy(true);
    try {
      const response = await fetch(withChannelId(`/api/jobs/${encodeURIComponent(jobId)}/b2`, productId), { method: 'POST' });
      const body = await readApiJson(response);
      if (!response.ok) throw new Error(body.error || 'Could not archive this report in Backblaze B2.');
      const mediaPath = `/api/jobs/${encodeURIComponent(jobId)}/b2/media`;
      setReport(current => current ? { ...current, originalVideoUrl: withChannelId(`${mediaPath}?track=source`, productId), dubbedVideoUrl: withChannelId(`${mediaPath}?track=dub`, productId), originalB2Key: body.originalB2Key, dubbedB2Key: body.dubbedB2Key, reportB2Key: body.reportB2Key } : current);
      setNotice(body.warning || (body.vercelCopyDeleted ? 'The complete report and both videos are saved in private Backblaze B2. Their Vercel Blob copies were deleted.' : 'The complete report and both videos are saved in Backblaze B2. Vercel cleanup did not finish; the report is still safe in Backblaze B2.'));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not save the complete archive to Backblaze B2. The Vercel copies were kept.');
    } finally { setArchiveBusy(false); }
  }

  async function saveProjectName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (details?.readOnly) { setNotice('Shared projects are read-only.'); return; }
    const jobId = details?.jobId;
    const projectName = renameProjectValue.trim();
    if (!jobId) { setNotice('This project cannot be renamed because its job ID is unavailable.'); return; }
    if (!projectName) { setNotice('Enter a project name before saving.'); return; }
    if (projectName.length > 120) { setNotice('Project names must be 120 characters or fewer.'); return; }

    setRenameProjectBusy(true);
    try {
      const response = await fetch(withChannelId(`/api/jobs/${encodeURIComponent(jobId)}`, productId), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectName }),
      });
      const body = await readApiJson(response);
      if (!response.ok) throw new Error(body.error || 'Could not rename this project.');
      const savedName = typeof body.projectName === 'string' ? body.projectName : projectName;
      setProjects(current => current.map(project => project.jobId === jobId
        ? { ...project, title: savedName, initials: savedName.slice(0, 2).toUpperCase() }
        : project));
      setDetails(current => current?.jobId === jobId ? { ...current, title: savedName, initials: savedName.slice(0, 2).toUpperCase() } : current);
      setReport(current => current ? { ...current, project: savedName } : current);
      setLatestReport(current => current ? { ...current, project: savedName } : current);
      setRenameProjectOpen(false);
      setNotice('Project renamed.');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not rename this project.');
    } finally {
      setRenameProjectBusy(false);
    }
  }

  async function deleteProject(project: Project) {
    if (project.readOnly) { setNotice('Shared projects are read-only.'); return; }
    if (!project.jobId) { setNotice('This project cannot be deleted because its job ID is unavailable.'); return; }
    setDeletingProjectId(project.jobId);
    try {
      const response = await fetch(withChannelId(`/api/jobs/${encodeURIComponent(project.jobId)}`, productId), { method: 'DELETE' });
      const body = await readApiJson(response);
      if (!response.ok) throw new Error(body.error || 'Could not delete this project.');
      setProjects(current => current.filter(item => item.jobId !== project.jobId));
      setDetails(current => current?.jobId === project.jobId ? null : current);
      setProjectMenuId(null);
      setDeleteConfirmId(null);
      setReportPage(false);
      setReportDeleteConfirmOpen(false);
      setNotice(`Deleted “${project.title}”.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Could not delete this project.');
    } finally {
      setDeletingProjectId(null);
    }
  }

  function playSegment(videoId: string, seconds: number, endSeconds?: number, includeContext = false) {
    const video = document.getElementById(videoId) as HTMLVideoElement | null;
    if (!video) return;
    const requestId = String(Number(video.dataset.reviewRequest || 0) + 1);
    video.dataset.reviewRequest = requestId;
    const rangeKey = clipKey(videoId, seconds, endSeconds);
    const playbackStart = includeContext ? Math.max(0, seconds - 10) : seconds;
    const requestedEnd = endSeconds ?? seconds;
    const playbackEnd = includeContext ? requestedEnd + 10 : endSeconds;
    if (video.dataset.reviewRange === rangeKey && (!video.paused || video.seeking)) {
      video.dataset.reviewRequest = String(Number(requestId) + 1);
      video.pause();
      video.ontimeupdate = null;
      setPlayingClip(null);
      return;
    }
    document.querySelectorAll<HTMLVideoElement>('.audio-review-grid video').forEach(other => {
      if (other !== video) {
        other.dataset.reviewRequest = String(Number(other.dataset.reviewRequest || 0) + 1);
        other.pause();
        other.ontimeupdate = null;
      }
    });
    video.pause();
    video.ontimeupdate = null;
    video.dataset.reviewRange = rangeKey;
    setPlayingClip(rangeKey);
    const startPlayback = async () => {
      try {
        if (video.readyState < HTMLMediaElement.HAVE_METADATA) {
          await new Promise<void>((resolve, reject) => {
            const timeout = window.setTimeout(() => { cleanup(); reject(new Error('Video metadata did not load.')); }, 8000);
            const cleanup = () => { window.clearTimeout(timeout); video.removeEventListener('loadedmetadata', loaded); video.removeEventListener('error', failed); };
            const loaded = () => { cleanup(); resolve(); };
            const failed = () => { cleanup(); reject(new Error('Video could not be loaded.')); };
            video.addEventListener('loadedmetadata', loaded, { once: true });
            video.addEventListener('error', failed, { once: true });
          });
        }
        if (video.dataset.reviewRequest !== requestId) return;
        const target = Math.max(0, Math.min(playbackStart, Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.05) : playbackStart));
        let seeked: Promise<void> = Promise.resolve();
        if (Math.abs(video.currentTime - target) > 0.08) {
          seeked = new Promise<void>((resolve, reject) => {
            const cleanup = () => { window.clearTimeout(timeout); video.removeEventListener('seeked', onSeeked); };
            const timeout = window.setTimeout(() => {
              cleanup();
              Math.abs(video.currentTime - target) <= 0.75
                ? resolve()
                : reject(new Error('The video did not seek to the selected finding.'));
            }, 5000);
            const onSeeked = () => { cleanup(); resolve(); };
            video.addEventListener('seeked', onSeeked, { once: true });
          });
          video.currentTime = target;
        }
        if (video.dataset.reviewRequest !== requestId) return;
        const stopAt = playbackEnd === undefined ? undefined : Math.min(playbackEnd, Number.isFinite(video.duration) ? Math.max(target, video.duration - 0.05) : playbackEnd);
        if (stopAt !== undefined && stopAt > target) {
          video.ontimeupdate = () => {
            if (video.currentTime >= stopAt) {
              video.pause();
              video.ontimeupdate = null;
              setPlayingClip(current => current === rangeKey ? null : current);
            }
          };
        }
        // Call play in the click gesture before awaiting the seek, so browser
        // autoplay policies do not reject playback after the asynchronous seek.
        await Promise.all([seeked, video.play()]);
        if (video.dataset.reviewRequest !== requestId) return;
        if (Math.abs(video.currentTime - target) > 0.75) throw new Error('The video did not reach the selected finding time.');
      } catch (error) {
        if (video.dataset.reviewRequest !== requestId) return;
        video.pause();
        video.ontimeupdate = null;
        setPlayingClip(null);
        const reason = error instanceof Error ? error.message : 'Unknown playback error.';
        setNotice(`Could not play this clip: ${reason}`);
      }
    };
    void startPlayback();
  }

  const folderLibraryVideoTypes: VideoFormType[] = workflowDashboardOpen ? [selectedVideoType] : ['short', 'long'];
  const folderLibraryFolders = folders
    .filter(folder => folderLibraryVideoTypes.includes(folder.video_type || 'short'))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const sarvamEditorUrl = details && details.sarvamJobId && !details.readOnly
    ? sarvamStudioEditorUrl(details.sarvamJobId, details.target)
    : null;

  return (
    <ProductDashboardShell
      productId={productId}
      accountEmail={accountEmail}
      accountAvatar={initialAccountAvatar}
      initialFeatureId="generate-sarvam"
      selectedVideoType={workflowDashboardOpen && !costEstimatePage ? selectedVideoType : null}
      onFeatureSelect={(featureId) => {
        if (featureId === 'cost-estimate') {
          setActiveFolderId(null);
          setWorkflowDashboardOpen(true);
          setCostEstimatePage(true);
          setCostEstimateOpen(false);
        } else {
          setActiveFolderId(null);
          setWorkflowDashboardOpen(false);
          setCostEstimatePage(false);
          setActiveWorkflow(featureId as 'generate-sarvam' | 'start-review');
        }
      }}
      onVideoTypeSelect={(videoType) => {
        setSelectedVideoType(videoType);
        setSelectedTaskDate(null);
        setActiveFolderId(null);
        setWorkflowDashboardOpen(true);
      }}
    >
      {workflowProjectOpen && <div className="modal-backdrop workflow-project-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget&&!workflowProjectBusy)setWorkflowProjectOpen(false)}}><section className="workflow-project-modal" role="dialog" aria-modal="true" aria-labelledby="workflow-project-title">
        <button type="button" className="modal-close icon-btn" onClick={()=>{if(!workflowProjectBusy)setWorkflowProjectOpen(false)}} aria-label="Close"><X size={18}/></button><span className="folder-create-icon"><FolderOpen size={19}/></span><div className="section-kicker">START A WORKFLOW</div><h2 id="workflow-project-title">{workflowVideoType ? `Choose a ${workflowVideoType === 'short' ? 'Short-form' : 'Long-form'} project` : 'What video format?'}</h2><p className="modal-intro">{workflowVideoType ? 'Choose a project folder for this video, or create a new one.' : 'Choose Short-form (Shorts) or Long-form before selecting a project.'}</p>
        {workflowProjectCreating ? <form onSubmit={createWorkflowProject}><label className="field-label">Project name<input className="text-input" autoFocus value={workflowProjectName} onChange={event=>setWorkflowProjectName(event.target.value)} maxLength={80} placeholder="e.g. How much protein in milk?" required /></label>{workflowProjectError&&<div className="auth-error folder-create-error" role="alert">{workflowProjectError}</div>}<div className="folder-create-actions"><button type="button" className="secondary-btn" onClick={()=>{setWorkflowProjectCreating(false);setWorkflowProjectError('')}} disabled={workflowProjectBusy}>Back</button><button type="submit" className="primary-btn" disabled={workflowProjectBusy}>{workflowProjectBusy?<><span className="spinner"/> Creating…</>:<><FolderPlus size={15}/> Create project</>}</button></div></form> : !workflowVideoType ? <div className="video-format-options"><button type="button" className="video-format-option" onClick={()=>setWorkflowVideoType('short')}><span className="video-format-icon short"><span className="video-platform-pair"><Instagram size={13}/><Youtube size={13}/></span></span><span><b>Short-form</b><small>Instagram Reels · YouTube Shorts</small></span><ArrowRight size={16}/></button><button type="button" className="video-format-option" onClick={()=>setWorkflowVideoType('long')}><span className="video-format-icon long"><Youtube size={17}/></span><span><b>Long-form</b><small>Full-length videos and episodes</small></span><ArrowRight size={16}/></button></div> : <><button type="button" className="workflow-format-back" onClick={()=>setWorkflowVideoType(null)}><ArrowLeft size={14}/> Change video format</button><div className="workflow-project-options"><button type="button" className="workflow-project-option" onClick={()=>continueWorkflowInProject('')}><FolderOpen size={17}/><span><b>All videos</b><small>Save without assigning a project folder.</small></span><small>{projects.filter(project=>!project.isExample&&!project.folderId).length}</small><ArrowRight size={15}/></button>{folders.filter(folder=>folder.video_type===workflowVideoType).map(folder=><button type="button" className="workflow-project-option" key={folder.id} onClick={()=>continueWorkflowInProject(folder.id)}><Folder size={17}/><span><b>{folder.name}</b><small>{workflowVideoType==='short'?'Instagram Reels · YouTube Shorts':'YouTube video'}</small></span><small>{projects.filter(project=>!project.isExample&&project.folderId===folder.id).length}</small><ArrowRight size={15}/></button>)}{foldersLoading&&<div className="workflow-project-loading"><span className="spinner"/> Loading projects…</div>}{!foldersLoading&&!folders.some(folder=>folder.video_type===workflowVideoType)&&<div className="workflow-project-empty">No {workflowVideoType==='short'?'Short-form':'Long-form'} folders yet. Create one to continue.</div>}</div><button type="button" className="workflow-project-create" onClick={()=>{setWorkflowProjectCreating(true);setWorkflowProjectError('')}}><FolderPlus size={15}/> Create {workflowVideoType==='short'?'Short-form':'Long-form'} project</button></>}
      </section></div>}
      {folderDialogOpen && <div className="modal-backdrop folder-create-backdrop" onMouseDown={event=>{if(event.target===event.currentTarget&&!folderSaving)setFolderDialogOpen(false)}}><form className="folder-create-modal" onSubmit={createFolder}>
        <button type="button" className="modal-close icon-btn" onClick={()=>{if(!folderSaving)setFolderDialogOpen(false)}} aria-label="Close"><X size={18}/></button><span className="folder-create-icon"><FolderPlus size={19}/></span><div className="section-kicker">ORGANIZE YOUR VIDEOS</div><h2>New folder</h2><p className="modal-intro">Group dubbed videos and their QA findings in one place.</p>
        <div className="folder-video-type-choice" role="group" aria-label="Folder video format"><button type="button" className={cx('folder-video-type-option',folderVideoType==='short'&&'selected')} aria-pressed={folderVideoType==='short'} onClick={()=>setFolderVideoType('short')}><b>Short-form</b><small>Reels and Shorts</small><FolderPlatformBadges videoType="short"/></button><button type="button" className={cx('folder-video-type-option',folderVideoType==='long'&&'selected')} aria-pressed={folderVideoType==='long'} onClick={()=>setFolderVideoType('long')}><b>Long-form</b><small>Full-length videos</small><FolderPlatformBadges videoType="long"/></button></div>
        <label className="field-label">Folder name<input className="text-input" autoFocus value={folderName} onChange={event=>setFolderName(event.target.value)} maxLength={80} placeholder="e.g. How much protein in milk?" required /></label>
        {folderError&&<div className="auth-error folder-create-error" role="alert">{folderError}</div>}
        <div className="folder-create-actions"><button type="button" className="secondary-btn" onClick={()=>setFolderDialogOpen(false)} disabled={folderSaving}>Cancel</button><button type="submit" className="primary-btn" disabled={folderSaving||!folderVideoType}>{folderSaving?<><span className="spinner"/> Creating folder…</>:<><FolderPlus size={15}/> Create folder</>}</button></div>
      </form></div>}
      {folderTypeAssignmentId && <div className="modal-backdrop folder-create-backdrop" role="presentation"><section className="folder-create-modal folder-type-assignment-modal" role="dialog" aria-modal="true" aria-labelledby="folder-type-assignment-title"><span className="folder-create-icon"><Folder size={19}/></span><div className="section-kicker">ONE-TIME FOLDER SETUP</div><h2 id="folder-type-assignment-title">Choose a format for “{folders.find(folder=>folder.id===folderTypeAssignmentId)?.name || 'this folder'}”</h2><p className="modal-intro">Choose where this existing folder belongs. You only need to do this once.</p><div className="folder-video-type-choice" role="group" aria-label="Folder video format"><button type="button" className="folder-video-type-option" disabled={folderTypeAssignmentSaving} onClick={()=>void assignFolderVideoType('short')}><b>Short-form</b><small>Reels and Shorts</small><FolderPlatformBadges videoType="short"/></button><button type="button" className="folder-video-type-option" disabled={folderTypeAssignmentSaving} onClick={()=>void assignFolderVideoType('long')}><b>Long-form</b><small>Full-length videos</small><FolderPlatformBadges videoType="long"/></button></div><button type="button" className="folder-type-later" onClick={()=>setFolderTypeAssignmentId(null)} disabled={folderTypeAssignmentSaving}>Choose later</button></section></div>}
      {renameFolderOpen && activeFolderId && <div className="modal-backdrop folder-create-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget&&!renameFolderSaving)setRenameFolderOpen(false)}}><form className="folder-create-modal" role="dialog" aria-modal="true" aria-labelledby="rename-folder-title" onSubmit={renameActiveFolder}>
        <button type="button" className="modal-close icon-btn" onClick={()=>{if(!renameFolderSaving)setRenameFolderOpen(false)}} aria-label="Close rename folder dialog"><X size={18}/></button><span className="folder-create-icon"><Pencil size={18}/></span><div className="section-kicker">PROJECT FOLDER</div><h2 id="rename-folder-title">Rename folder</h2><p className="modal-intro">Update the name for this folder. Its videos will stay in place.</p>
        <label className="field-label">Folder name<input className="text-input" autoFocus value={renameFolderName} onChange={event=>setRenameFolderName(event.target.value)} maxLength={80} required /></label>
        {renameFolderError&&<div className="auth-error folder-create-error" role="alert">{renameFolderError}</div>}
        <div className="folder-create-actions"><button type="button" className="secondary-btn" onClick={()=>setRenameFolderOpen(false)} disabled={renameFolderSaving}>Cancel</button><button type="submit" className="primary-btn" disabled={renameFolderSaving || !renameFolderName.trim()}>{renameFolderSaving?<><span className="spinner"/> Saving…</>:<><Check size={15}/> Save name</>}</button></div>
      </form></div>}
      {folderDeleteConfirmOpen && activeFolderId && <div className="modal-backdrop folder-delete-backdrop" role="presentation" onMouseDown={event=>{if(event.target===event.currentTarget&&!deletingFolderId)setFolderDeleteConfirmOpen(false)}}><section className="folder-delete-modal" role="alertdialog" aria-modal="true" aria-labelledby="folder-delete-title">
        <span className="folder-delete-icon"><Trash2 size={19}/></span><div className="section-kicker">DELETE PROJECT FOLDER</div><h2 id="folder-delete-title">Delete this folder?</h2><p>Its {folderProjects.length} videos will move back to Projects and stay in your account.</p><div className="folder-delete-actions"><button type="button" className="secondary-btn" onClick={()=>setFolderDeleteConfirmOpen(false)} disabled={Boolean(deletingFolderId)}>Cancel</button><button type="button" className="folder-delete-confirm" onClick={()=>void deleteActiveFolder()} disabled={Boolean(deletingFolderId)}>{deletingFolderId?<><span className="spinner"/> Deleting…</>:<><Trash2 size={14}/> Delete folder</>}</button></div>
      </section></div>}
      {searchOpen && <div className={`spotlight-backdrop${spotlightClosing ? ' closing' : ''}`} role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) closeSpotlight(); }}>
        <section className="spotlight-panel" role="dialog" aria-modal="true" aria-label="Search workspace projects" style={{ transformOrigin: `${spotlightOrigin.x}px ${spotlightOrigin.y}px` }}>
          <div className="spotlight-input-row"><Search size={21} aria-hidden="true"/><input ref={searchInputRef} value={query} onChange={event => setQuery(event.target.value)} placeholder={activeFolderId ? "Search videos, languages, or status..." : "Search project folders..."} aria-label={activeFolderId ? "Search videos, languages, or status" : "Search project folders"} onKeyDown={event => { if (event.key === 'Enter' && (searchFolders.length || searchProjects.length)) { event.preventDefault(); openFirstSearchResult(); } }} /><button type="button" className="spotlight-escape" onClick={closeSpotlight}>ESC</button></div>
          <div className="spotlight-results" role="listbox" aria-label="Matching workspace items">
            {searchFolders.length > 0 && <><div className="spotlight-section-label">{query.trim() ? 'PROJECT FOLDERS' : 'RECENT FOLDERS'}</div>{searchFolders.map(folder => <button type="button" key={folder.id} className="spotlight-result spotlight-folder-result" role="option" aria-selected="false" onClick={() => openSearchFolder(folder)}>
              <span className="spotlight-folder-icon"><Folder size={16}/></span><span className="spotlight-result-copy"><b>{folder.name}</b><small>{projects.filter(project => project.folderId === folder.id && !project.isExample).length} videos in this project</small></span><span className="spotlight-status">Folder</span><ArrowRight className="spotlight-result-arrow" size={16}/>
            </button>)}</>}
            {searchProjects.length > 0 && <><div className="spotlight-section-label">{query.trim() ? 'MATCHING VIDEOS' : 'RECENT VIDEOS'}</div>{searchProjects.map(project => <button type="button" key={project.isExample ? 'shared-example' : project.jobId || project.title} className="spotlight-result" role="option" aria-selected="false" onClick={() => openSearchProject(project)}>
              <span className={`spotlight-project-icon ${project.color}`}>{project.initials}</span><span className="spotlight-result-copy"><b>{project.title}</b><small>{project.source} <ArrowRight size={11}/> {project.target} <i>·</i> {project.date}</small></span><span className={`spotlight-status ${projectStatusClass(project)}`}>{projectStatusLabel(project)}</span><ArrowRight className="spotlight-result-arrow" size={16}/>
            </button>)}</>}
            {!searchFolders.length && !searchProjects.length && <div className="spotlight-empty"><Search size={19}/><b>No matching projects or folders</b><span>Try a folder name, video title, language, or status.</span></div>}
          </div>
          <footer className="spotlight-footer"><span><kbd>↵</kbd> {activeFolderId ? 'Open video' : 'Open folder'}</span><span><kbd>ESC</kbd> Close</span><span><kbd>⌘ K</kbd> Search</span></footer>
        </section>
      </div>}
      {!workflowDashboardOpen && !costEstimatePage && showSarvamGuide && <section className="workflow-dashboard-home" aria-label="Getting started">
        <section className="qa-flow workflow-onboarding" aria-labelledby="workflow-onboarding-title">
          <header className="qa-flow-heading">
            <div className="workflow-onboarding-title"><span className="qa-flow-brand sarvam"><SarvamLogoMark/></span><div><span className="section-kicker">GETTING STARTED</span><h2 id="workflow-onboarding-title">How to generate a dub with Sarvam</h2><p>Choose a format from the navigation, then follow these four steps to create and review a dub.</p></div></div>
            <span className="qa-flow-time"><Clock3 size={14}/> 4 simple steps</span>
          </header>
          <ol className="qa-flow-steps">
            <li><span className="qa-step-number">01</span><span><b>Choose a video format</b><p>Select Short-form or Long-form from the navigation.</p></span></li>
            <li><span className="qa-step-number">02</span><span><b>Add your source video</b><p>Choose a project folder and upload the original video.</p></span></li>
            <li><span className="qa-step-number">03</span><span><b>Generate with Sarvam</b><p>Select the target language and create the dubbed video.</p></span></li>
            <li><span className="qa-step-number">04</span><span><b>Review the result</b><p>Check the QA report and review any flagged moments.</p></span></li>
          </ol>
        </section>
      </section>}
          {costEstimatePage && <section className="cost-dashboard-page" aria-label="Cost estimate dashboard">
            <header className="welcome-row"><div><h1>Cost estimate</h1><p className="welcome-subtitle">Estimate provider costs across every project in your workspace.</p></div></header>
            <section className="cost-steps-panel panel" aria-labelledby="cost-steps-title"><div className="panel-heading"><div><div className="section-kicker">COST ESTIMATE</div><h2 id="cost-steps-title">How the estimate works</h2></div></div><ol className="cost-steps-list"><li><b>1. Set video length</b><span>Uses measured source duration when available. Enter or adjust minutes for each video.</span></li><li><b>2. Select workflow</b><span>Generated-dub and existing-dub workflows both estimate two Saaras transcriptions and Gemini review.</span></li><li><b>3. Estimate Sarvam</b><span>Both workflows apply the rate for two Saaras tracks.</span></li><li><b>4. Estimate Gemini</b><span>Uses editable input and output token assumptions for transcript and audio review.</span></li></ol></section>
            <section className="cost-workspace-grid" aria-label="Project folder cost estimates"><div className="cost-projects-panel panel"><div className="panel-heading"><div><div className="section-kicker">YOUR WORKSPACE</div><h2>Project folders <span className="heading-count">{folderCostEstimates.length}</span></h2></div><span className="cost-workspace-caption">Select a folder to see its videos and estimate.</span></div><div className="cost-project-table-wrap"><table className="cost-project-table"><thead><tr><th>Project folder</th><th>Videos</th><th>Estimated spend</th><th aria-label="Open folder estimate"/></tr></thead><tbody>{foldersLoading ? <tr><td colSpan={4} className="cost-empty">Loading project folders…</td></tr> : folderCostEstimates.length ? folderCostEstimates.map(item=><tr key={item.folder.id} tabIndex={0} onClick={event=>openCostEstimator(item.folder.id,event.currentTarget)} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openCostEstimator(item.folder.id,event.currentTarget)}}}><td><b>{item.folder.name}</b><small>Project folder</small></td><td>{item.rows.length} {item.rows.length===1?'video':'videos'}</td><td><b>{usdInrRate === null ? (exchangeRateLoading ? 'Loading…' : '—') : formatEstimate(item.totals.sarvamInr + item.totals.geminiUsd * usdInrRate,'INR')}</b></td><td><ArrowRight size={16}/></td></tr>) : <tr><td colSpan={4} className="cost-empty">Create a project folder to estimate its videos.</td></tr>}</tbody></table></div></div>
              <aside className="cost-spend-panel panel"><div className="section-kicker">WORKSPACE TOTAL</div><h2>Total estimated spend</h2><p>Combined estimates for videos saved inside your project folders.</p><div className="cost-spend-total"><span>Sarvam dubbing</span><b>{formatEstimate(costEstimateTotals.dubbingInr,'INR')}</b></div><div className="cost-spend-total"><span>Saaras v4 transcription</span><b>{formatEstimate(costEstimateTotals.saarasInr,'INR')}</b></div><div className="cost-spend-total"><span>Gemini</span><b>{formatEstimate(costEstimateTotals.geminiUsd,'USD')}<small className="cost-converted-value">≈ {usdInrRate === null ? (exchangeRateLoading ? 'Loading rate…' : 'Rate unavailable') : formatEstimate(costEstimateTotals.geminiUsd * usdInrRate,'INR')}</small></b></div><div className="cost-spend-meta"><span>{costEstimateTotals.minutes.toFixed(1)} video minutes</span><b>{costEstimateTotals.estimatedCount} / {costEstimateRows.length} estimated</b></div><div className="cost-total-costing"><span>Total costing</span><b>{usdInrRate === null ? '—' : formatEstimate(costEstimateTotals.sarvamInr + costEstimateTotals.geminiUsd * usdInrRate,'INR')}</b></div><div className="cost-exchange-rate">{usdInrRate === null ? (exchangeRateLoading ? 'Fetching current USD → INR rate…' : 'Exchange rate unavailable right now.') : `Reference rate: 1 USD = ₹${usdInrRate.toFixed(4)}${exchangeRateDate ? ` · ${new Date(exchangeRateDate).toLocaleDateString()}` : ''}`}</div></aside>
            </section>
          </section>}
          {!costEstimatePage && workflowDashboardOpen && <section className={`welcome-row${activeFolderId ? ' folder-welcome-row' : ''}`}>
            <div><h1>{activeFolderId ? activeFolder?.name : isSarvamWorkflow ? 'Create a dub in your target language, then review it' : 'Review your existing dub against its original'}</h1>{activeFolderId === ALL_VIDEOS_FOLDER_ID && <p className="welcome-subtitle">Review and recover videos across your workspace.</p>}</div>
            <div className="welcome-actions">
              {activeFolderId && <>
                <button type="button" className="folder-back-button" onClick={()=>{setActiveFolderId(null);setActiveTab('All projects')}}><ArrowLeft size={15}/> Back to projects</button>
                {activeFolder?.is_owner && <>
                  <button type="button" className="folder-share-trigger" onClick={()=>void toggleActiveFolderSharing()} disabled={sharingFolderId===activeFolder.id} aria-pressed={activeFolder.is_shared}>
                    <Share2 size={14}/>{sharingFolderId===activeFolder.id ? 'Saving…' : activeFolder.is_shared ? 'Shared with all' : 'Share to all'}
                  </button>
                  <button type="button" className="folder-rename-trigger" onClick={()=>{setRenameFolderName(activeFolder.name);setRenameFolderError('');setRenameFolderOpen(true)}}><Pencil size={14}/> Rename folder</button>
                  <button type="button" className="folder-delete-trigger" onClick={()=>setFolderDeleteConfirmOpen(true)}><Trash2 size={14}/> Delete folder</button>
                </>}
                  {activeFolder?.is_owner && isSarvamWorkflow && activeFolderId !== ALL_VIDEOS_FOLDER_ID && <FolderYoutubePublish folderId={activeFolder.id} channelId={productId} projects={folderProjects}/>}
                <button ref={costEstimateButtonRef} type="button" className="folder-cost-estimate-trigger" onClick={event=>openCostEstimator(activeFolderId,event.currentTarget)}><Calculator size={15}/> Cost estimate</button>
              </>}
              {!activeFolderId && <button type="button" className="folder-back-button" onClick={() => { setWorkflowDashboardOpen(false); setActiveFolderId(null); }}><ArrowLeft size={15}/> Change format</button>}
              <button className="primary-btn" onClick={openActiveWorkflow}>{isSarvamWorkflow ? <SarvamLogoMark/> : <FileAudio size={17}/>} {workflow.action}</button>
            </div>
          </section>}

      {!costEstimatePage && workflowDashboardOpen && activeFolder?.source_url && <section className="folder-request-details" aria-label="Video Manager request details">
        <a href={activeFolder.source_url} target="_blank" rel="noopener noreferrer">Open requested source <ExternalLink size={14}/></a>
        {activeFolder.target_languages?.length ? <div className="folder-request-languages">
          <span className="folder-request-language-label">Requested languages <b>{activeFolder.target_languages.length}</b></span>
          <div className="folder-request-language-list">{activeFolder.target_languages.map(language => <span className="folder-request-language" key={language}>{language}</span>)}</div>
        </div> : null}
      </section>}

      {!costEstimatePage && workflowDashboardOpen && !activeFolderId && <section className="workflow-overview-grid" aria-label={`${selectedVideoType === 'short' ? 'Short-form' : 'Long-form'} incoming video requests`}>
        <IncomingVideoRequests channelId={productId} videoType={selectedVideoType} selectedDate={selectedTaskDate} onRequestsChange={setIncomingRequests} onFolderCreated={(folder: IncomingVideoProjectFolder) => setFolders(current => [folder, ...current.filter(item => item.id !== folder.id)])}/>

        <section className="workflow-calendar-panel panel" aria-label="Filter incoming requests by date">
          <header className="workflow-overview-heading">
            <div className="workflow-overview-title"><span><CalendarDays size={16}/></span><div><span className="section-kicker">REQUEST CALENDAR</span><h2>{taskMonthLabel}</h2></div></div>
            <div className="workflow-calendar-controls"><button type="button" aria-label="Previous month" onClick={() => { setVisibleTaskMonth(month => new Date(month.getFullYear(), month.getMonth() - 1, 1)); setSelectedTaskDate(null); }}><ChevronLeft size={16}/></button><button type="button" aria-label="Next month" onClick={() => { setVisibleTaskMonth(month => new Date(month.getFullYear(), month.getMonth() + 1, 1)); setSelectedTaskDate(null); }}><ChevronRight size={16}/></button></div>
          </header>
          <div className="workflow-calendar-grid" role="grid" aria-label={taskMonthLabel}>
            {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map(day => <span className="workflow-calendar-weekday" role="columnheader" key={day}>{day}</span>)}
            {Array.from({ length: taskMonthFirstWeekday }, (_, index) => <span className="workflow-calendar-spacer" aria-hidden="true" key={`empty-${index}`}/>)}
            {Array.from({ length: taskMonthDays }, (_, index) => {
              const day = index + 1;
              const dateKey = localDateKey(new Date(visibleTaskMonth.getFullYear(), visibleTaskMonth.getMonth(), day));
              const count = taskCountsByDate[dateKey] || 0;
              const today = dateKey === localDateKey(new Date());
              return <button type="button" role="gridcell" key={dateKey} className={`workflow-calendar-day${count ? ' has-activity' : ''}${today ? ' today' : ''}`} aria-label={`${dateKey}${count ? `, ${count} active requests` : ', no active requests'}`} aria-pressed={selectedTaskDate === dateKey} onClick={() => setSelectedTaskDate(dateKey)}><span>{day}</span>{count > 0 && <i>{count > 9 ? '9+' : count}</i>}</button>;
            })}
          </div>
          <footer className="workflow-calendar-footer"><span>Choose a date to view active requests submitted that day.</span>{selectedTaskDate && <button type="button" onClick={() => setSelectedTaskDate(null)}>Clear date</button>}</footer>
        </section>
      </section>}

      {!costEstimatePage && workflowDashboardOpen && activeFolderId && activeFolderId !== ALL_VIDEOS_FOLDER_ID && <section className="folder-overview-grid" aria-label="Project overview"><IndiaCommunityMapCard projects={folderProjects} compact selectedState={selectedMapState} onStateSelect={setSelectedMapState}/><FolderReviewCalendarCard projects={projects} folderId={activeFolderId}/></section>}

      {!costEstimatePage && !activeFolderId && !reportPage && <section className="folder-library panel" aria-label="Project folders">
        <button type="button" className="folder-back-button" onClick={() => { setQuery(''); setSelectedMapState(null); setWorkflowDashboardOpen(true); setActiveFolderId(ALL_VIDEOS_FOLDER_ID); setActiveTab('All projects'); }}>
          <FolderOpen size={15}/> All videos
        </button>
        <div className="panel-heading"><div><div className="section-kicker">YOUR WORKSPACE</div><h3>Project folders <span className="heading-count">{folderLibraryFolders.length}</span></h3></div><div className="project-tools">
          <button ref={searchTriggerRef} type="button" className="search-box search-trigger" onClick={()=>{setQuery("");openSpotlight()}} aria-haspopup="dialog" aria-expanded={searchOpen}><Search size={15}/><span>Search projects</span><kbd>⌘ K</kbd></button><button type="button" className="text-action" onClick={()=>{setFolderError("");setFolderName("");setFolderVideoType(selectedVideoType);setFolderDialogOpen(true)}}><FolderPlus size={14}/> New folder</button></div></div>
        {foldersLoading ? <div className="folder-library-empty">Loading project folders…</div> : <div className={`folder-library-grid ${workflowDashboardOpen ? 'workspace-view' : 'overview-view'}`}>
          {folderLibraryVideoTypes.map(videoType => {
            const formatFolders = folderLibraryFolders.filter(folder => (folder.video_type || 'short') === videoType);
            return <section className="folder-type-column" key={videoType}>
            <header><div><b>{videoType === 'short' ? 'Short form' : 'Long form'}</b><FolderPlatformBadges videoType={videoType}/></div><span>{formatFolders.length}</span></header>
            {formatFolders.map(folder => {
              const progress = folderProgress.get(folder.id) || emptyFolderProgress;
              const progressAvailable = jobHistoryState === 'ready';
              const qaPercent = progressAvailable && progress.total ? Math.round(progress.qaReports / progress.total * 100) : 0;
              const statusItems: { kind: 'in-progress' | 'mistake' | 'failed'; count: number; label: string }[] = [];
              if (progressAvailable && progress.inProgress) statusItems.push({ kind: 'in-progress', count: progress.inProgress, label: 'in progress' });
              if (progressAvailable && progress.mistakes) statusItems.push({ kind: 'mistake', count: progress.mistakes, label: progress.mistakes === 1 ? 'mistake' : 'mistakes' });
              if (progressAvailable && progress.failed) statusItems.push({ kind: 'failed', count: progress.failed, label: 'failed' });
              const progressLabel = !progressAvailable
                ? jobHistoryState === 'loading' ? 'Loading video progress…' : 'Progress unavailable'
                : progress.total === 0 ? 'No videos sent yet' : progress.qaReports === progress.total ? 'All reviewed' : 'QA pending';
              const statusSummary = statusItems.map(item => `${item.count} ${item.label}`).join(', ') || progressLabel;
              return <button
                type="button"
                className="folder-library-card"
                key={folder.id}
                onClick={() => { setSelectedVideoType(folder.video_type || 'short'); setSelectedTaskDate(null); setWorkflowDashboardOpen(true); setActiveFolderId(folder.id); setActiveTab('All projects'); }}
                aria-label={`${folder.name}: ${progressAvailable ? `${progress.dubbed} of ${progress.total} videos dubbed, ${progress.qaReports} QA reports, ${statusSummary}` : progressLabel}. Open folder.`}
              >
                <Folder size={19}/>
                <span>
                  <b>{folder.name}</b>
                  <span className="folder-library-metrics">
                    <span className="folder-library-metric"><b>{progressAvailable ? `${progress.dubbed}/${progress.total}` : '—'}</b><small>Dubbed</small></span>
                    <span className="folder-library-metric"><b>{progressAvailable ? `${progress.qaReports}/${progress.total}` : '—'}</b><small>QA reports</small></span>
                    {statusItems.map(item => <span className={`folder-library-status ${item.kind}`} key={item.kind}><b>{item.count}</b><small>{item.label}</small></span>)}
                    {!statusItems.length && <span className={`folder-library-status ${progressAvailable && progress.total > 0 && progress.qaReports === progress.total ? 'ready' : 'neutral'}`}><small>{progressLabel}</small></span>}
                  </span>
                  {progressAvailable && progress.total > 0 && <span className="folder-library-meter" aria-hidden="true"><span style={{ width: `${qaPercent}%` }}/></span>}
                </span>
                <ArrowRight size={16}/>
              </button>;
            })}
            {!formatFolders.length && <div className="folder-type-empty">{videoType === 'short' ? 'Short-form project folders will appear here.' : 'Long-form project folders will appear here.'}</div>}
          </section>;
          })}
        </div>}
      </section>}

          {!costEstimatePage && workflowDashboardOpen && activeFolderId && <section className="work-grid folder-work-grid"><div className="projects-panel panel"><div className="panel-heading"><div><div className="section-kicker">YOUR WORKSPACE</div><h3>{activeFolderId ? folders.find(folder=>folder.id===activeFolderId)?.name : "Recent projects"} <span className="heading-count">{visibleProjects.length}</span></h3></div><button ref={searchTriggerRef} type="button" className="search-box search-trigger folder-project-search" onClick={()=>{setQuery("");openSpotlight()}} aria-haspopup="dialog" aria-expanded={searchOpen}><Search size={15}/><span>Search projects</span><kbd>⌘ K</kbd></button></div>{!activeFolderId && <section className="workspace-folders" aria-label="Project folders"><div className="workspace-folders-heading"><span>FOLDERS</span><button type="button" onClick={()=>{setFolderError("");setFolderName("");setFolderDialogOpen(true)}}><FolderPlus size={14}/> New folder</button></div><div className="workspace-folder-list"><button type="button" className={"workspace-folder"+(activeFolderId===null?" active":"")} onClick={()=>{setActiveFolderId(null);setActiveTab("All projects")}}><FolderOpen size={16}/><span>All videos</span><small>{projects.filter(project=>!project.isExample).length}</small></button>{folders.map(folder=><button type="button" key={folder.id} className={"workspace-folder"+(activeFolderId===folder.id?" active":"")} onClick={()=>{setActiveFolderId(folder.id);setActiveTab("All projects")}}><Folder size={16}/><span>{folder.name}</span><small>{projects.filter(project=>project.folderId===folder.id&&!project.isExample).length}</small></button>)}{foldersLoading&&<span className="workspace-folders-loading">Loading folders…</span>}</div></section>}<div className="project-table-wrap"><table className="project-table"><thead><tr><th scope="col">Name</th><th scope="col">Target language</th><th scope="col">Estimated time</th><th scope="col">Status</th><th scope="col">Download</th><th scope="col" aria-label="Actions"/></tr></thead><tbody>{visibleProjects.length ? visibleProjects.map((p)=><tr className={cx('project-table-row',p.isExample&&'example-project-row')} key={p.isExample?'shared-example':`${p.jobId || p.title}`} onClick={()=>{if(p.isExample){setNotice('This is a shared sample project. No video or QA report is attached.');return;}setProjectMenuId(null);setReport(null);setDetails(p)}}><td data-label="Name"><div className="project-table-name"><div className={`project-thumb ${p.color}`}><span>{p.initials}</span><div className="thumb-play"><Play size={10} fill="currentColor"/></div></div><span><button type="button" className="project-open" onClick={event=>{event.stopPropagation();if(p.isExample){setNotice('This is a shared sample project. No video or QA report is attached.');return;}setProjectMenuId(null);setReport(null);setDetails(p)}}><b>{p.title}</b>{p.isExample&&<span className="example-project-badge">Example</span>}</button><small>{p.source}{p.date ? <> · {p.date}</> : null}</small></span></div></td><td data-label="Target language"><span className="project-language-chip">{p.target}</span></td><td data-label="Estimated time" className="project-created-cell" title={p.completedSeconds ? `Actual processing time: ${formatDuration(p.completedSeconds)}` : undefined}>{p.completedSeconds ? formatDuration(p.completedSeconds) : ((costDurations[p.jobId || p.title] || (p.sourceDurationSeconds ? (p.sourceDurationSeconds / 60).toFixed(2) : "")) ? `~${estimateWorkflowTime(Number(costDurations[p.jobId || p.title] || (p.sourceDurationSeconds || 0) / 60))}` : "—")}</td><td data-label="Status"><span className={cx('status-pill',projectStatusClass(p))} aria-label={projectStatusLabel(p)}><i/>{projectStatusLabel(p)}</span></td><td data-label="Download"><button type="button" className="project-download-button" disabled={!p.dubbedAvailable||p.status==='In progress'||p.isExample||downloadingProjectId===p.jobId} onClick={event=>{event.stopPropagation();void downloadProjectDub(p)}}>{downloadingProjectId===p.jobId?<LoaderCircle size={15} className="spin"/>:<ArrowDownToLine size={15}/>} {downloadingProjectId===p.jobId?'Preparing?':'Download'}</button></td><td data-label="Actions">{!p.isExample&&<div className="project-actions" onClick={event=>event.stopPropagation()}><button type="button" className="row-more" aria-label={`Actions for ${p.title}`} aria-expanded={projectMenuId===p.jobId} onClick={event=>toggleProjectMenu(event,p.jobId??'')}><MoreHorizontal size={18}/></button>{projectMenuId===p.jobId && projectMenuPosition && createPortal(<div className="project-actions-menu" style={{ position: "fixed", top: projectMenuPosition.top, left: projectMenuPosition.left, right: "auto", zIndex: 2000 }}>{deleteConfirmId===p.jobId ? <><p>Delete this project and its stored files?</p><button type="button" className="project-delete-confirm" disabled={deletingProjectId===p.jobId} onClick={()=>void deleteProject(p)}>{deletingProjectId===p.jobId?'Deleting...':'Confirm delete'}</button><button type="button" onClick={()=>{setDeleteConfirmId(null);setProjectMenuId(null)}}>Cancel</button></> : <><button type="button" className="project-ready-option" disabled={p.readOnly||p.status==='In progress'||reviewingProjectId===p.jobId} onClick={()=>void toggleProjectReviewed(p)}><CheckCheck size={14}/>{reviewingProjectId===p.jobId?'Saving...':p.reviewed?'Remove Ready status':'Mark Ready'}</button><button type="button" className="project-view-option" onClick={()=>{setProjectMenuId(null);setReport(null);setDetails(p);setReportDeleteConfirmOpen(false);setReportPage(true)}}><FileText size={14}/>View report</button><label className="project-folder-select"><Folder size={14}/><select aria-label={`Move ${p.title} to folder`} title="Move to folder" value="" disabled={movingProjectId===p.jobId} onChange={event=>void moveProjectToFolder(p,event.target.value==="__all_videos__"?"":event.target.value)}><option value="" disabled>{movingProjectId===p.jobId?"Moving?":"Move to folder"}</option>{folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}{p.folderId&&<option value="__all_videos__">All videos</option>}</select></label><button type="button" className="project-delete-option" onClick={()=>setDeleteConfirmId(p.jobId??null)}><Trash2 size={14}/>Delete project</button></>}</div>,document.body)}</div>}</td></tr>) : <tr><td colSpan={6}><div className="empty-state"><Search size={19}/><b>{activeFolderId ? "No videos in this folder yet" : "No matching projects"}</b><span>{activeFolderId ? "Move a project here or start a new dub in this folder." : "Try another search."}</span></div></td></tr>}</tbody></table></div><button className="list-footer" onClick={()=>setNotice('You’re viewing the latest projects in this workspace.')}>Showing {visibleProjects.length} of {folderProjects.length} projects <ArrowDown size={13}/></button></div>

          <aside className="insight-column"><section className="review-panel panel"><div className="review-heading"><div className="section-kicker">LATEST FINDINGS</div><span className="queue-count">{displayedLatestReport?.findings.length || latestFindingProject?.issues || 0}</span></div>{displayedLatestReport?.findings.length ? <div className="review-latest">{displayedLatestReport.findings.slice(0,3).map((issue,index)=><button key={`${issue.title}-${index}`} className="issue-row" onClick={()=>latestFindingProject && setDetails(latestFindingProject)}><span className={cx('severity-mark',issue.severity)}>{issue.severity==='critical'?<Zap size={14}/>:<Activity size={14}/>}</span><span className="issue-copy"><b>{issue.title}</b><span>{issue.detail}</span><small><Languages size={11}/> {displayedLatestReport.targetLanguage} dub</small></span><ArrowRight className="issue-arrow" size={14}/></button>)}</div> : latestFindingProject ? <div className="review-empty"><b>{latestFindingProject.issues} flagged {latestFindingProject.issues === 1 ? 'finding' : 'findings'}</b><span>Open the latest report to see the flagged moments.</span></div> : <div className="review-empty"><b>No findings yet</b><span>Start either workflow to create a report here.</span></div>}<button className="queue-link" onClick={()=>latestFindingProject ? setDetails(latestFindingProject) : stateFolderProjects.length ? setDetails(stateFolderProjects[0]) : openActiveWorkflow()}>{latestFindingProject || stateFolderProjects.length ? 'Open latest report' : 'Start this workflow'} <ArrowRight size={14}/></button></section></aside></section>}



      {costEstimateOpen && <div className={`cost-estimate-backdrop${costEstimateClosing?' closing':''}`} onMouseDown={event=>{if(event.target===event.currentTarget)closeCostEstimator()}}><section className="cost-estimate-panel" role="dialog" aria-modal="true" aria-labelledby="cost-estimate-title" style={{transformOrigin:`${costDockOrigin.x}px ${costDockOrigin.y}px`}}><header className="cost-estimate-header"><div><div className="section-kicker">PROJECT COST ESTIMATE</div><h2 id="cost-estimate-title">{costEstimateSelectedFolderId ? folders.find(folder=>folder.id===costEstimateSelectedFolderId)?.name || 'Project estimate' : 'All project videos'}</h2><p>{costEstimateDockRows.length} videos{costEstimateSelectedFolderId ? ' in this project' : ' across your project folders'} · adjust the workflow or duration for each video below.</p></div><div className="cost-estimate-header-actions"><button type="button" className="cost-refresh-button" onClick={()=>void refreshCostEstimateDurations()} disabled={costRefreshBusy} aria-label="Refresh video durations" title="Fetch video durations and update the estimates">{costRefreshBusy?<LoaderCircle size={16} className="spin"/>:<RefreshCw size={16}/>}<span>{costRefreshBusy?'Refreshing':'Refresh'}</span></button><button type="button" className="icon-btn" onClick={closeCostEstimator} aria-label="Close cost estimator"><X size={18}/></button></div></header>
        <div className="cost-estimate-folder-detail"><div className="cost-estimate-summary"><article><span>Sarvam dubbing</span><b>{formatEstimate(costEstimateDockTotals.dubbingInr,'INR')}</b><small>Generated-dub workflow only</small></article><article><span>Saaras v4 transcription</span><b>{formatEstimate(costEstimateDockTotals.saarasInr,'INR')}</b><small>Original and dubbed audio tracks</small></article><article><span>Gemini QA</span><b>{usdInrRate === null ? '₹—' : formatEstimate(costEstimateDockTotals.geminiUsd * usdInrRate,'INR')}<small className="cost-inline-usd">{formatEstimate(costEstimateDockTotals.geminiUsd,'USD')}</small></b><small>Transcript and audio review</small></article><article className="cost-total-card"><span>{costEstimateSelectedFolderId ? 'Total project cost' : 'Total workspace cost'}</span><b>{usdInrRate === null ? '₹—' : formatEstimate(costEstimateDockTotals.sarvamInr + costEstimateDockTotals.geminiUsd * usdInrRate,'INR')}</b><small>Dubbing + Saaras + Gemini</small></article></div><div className="cost-estimate-table-wrap"><table className="cost-estimate-table"><thead><tr><th>Video</th><th>Workflow</th><th>Length</th><th>Sarvam dubbing</th><th>Saaras v4 (2 tracks)</th><th>Gemini</th></tr></thead><tbody>{costEstimateDockRows.length?costEstimateDockRows.map(row=><tr key={row.key}><td><b>{row.project.title}</b><small>{folders.find(folder=>folder.id===row.project.folderId)?.name} · {row.project.source} → {row.project.target} · {row.project.status}</small></td><td><select aria-label={`Workflow for ${row.project.title}`} value={row.mode} onChange={event=>setCostWorkflowModes(current=>({...current,[row.key]:event.target.value as 'sarvam'|'review'}))}><option value="sarvam">Sarvam dub + QA</option><option value="review">Existing dub QA</option></select></td><td><label className="cost-duration-field"><input aria-label={`Video length in minutes for ${row.project.title}`} type="number" min="0.01" step="0.1" value={costDurations[row.key]||''} placeholder="Minutes" onChange={event=>updateCostDuration(row.key,event.target.value)}/><span>min</span></label></td><td>{row.dubbingInr===null?'—':formatEstimate(row.dubbingInr,'INR')}</td><td>{row.saarasInr===null?'—':formatEstimate(row.saarasInr,'INR')}</td><td>{row.geminiUsd===null?'—':<>{usdInrRate === null ? '₹—' : formatEstimate(row.geminiUsd * usdInrRate,'INR')}<small className="cost-inline-usd">{formatEstimate(row.geminiUsd,'USD')}</small></>}</td></tr>):<tr><td colSpan={6} className="cost-empty">No videos are saved in this project folder yet.</td></tr>}</tbody></table></div></div>
        <details className="cost-rate-details" open={!costEstimateSelectedFolderId}><summary><Calculator size={14}/> Technologies and estimate assumptions</summary><div className="cost-rate-grid"><label><span>Sarvam dubbing · ₹/min</span><input type="number" min="0" step="0.1" value={costRates.dubbingPerMinute} onChange={event=>setCostRates(current=>({...current,dubbingPerMinute:Number(event.target.value)}))}/></label><label><span>Saaras v4 · ₹/track min</span><input type="number" min="0" step="0.01" value={costRates.speechToTextPerMinute} onChange={event=>setCostRates(current=>({...current,speechToTextPerMinute:Number(event.target.value)}))}/></label><label><span>Gemini input · $/1M tokens</span><input type="number" min="0" step="0.01" value={costRates.geminiInputUsdPerMillion} onChange={event=>setCostRates(current=>({...current,geminiInputUsdPerMillion:Number(event.target.value)}))}/></label><label><span>Gemini output · $/1M tokens</span><input type="number" min="0" step="0.01" value={costRates.geminiOutputUsdPerMillion} onChange={event=>setCostRates(current=>({...current,geminiOutputUsdPerMillion:Number(event.target.value)}))}/></label></div><div className="cost-tech-list"><span><b>Sarvam Dubbing API</b> · dubbing jobs, source duration billed; `editor_flow: false`.</span><span><b>Sarvam Saaras v4</b> · timestamped transcription for both tracks in generated-dub and existing-dub reviews.</span><span><b>Gemini {preflight?.geminiModel || '3.8 Flash'}</b> · transcript comparison and audio listening, estimated from input/output tokens per minute.</span><span><b>FFmpeg, Vercel Workflows, Blob, and Supabase</b> · hosting, processing, transfer, and storage charges are not included.</span></div><p className="cost-rate-note">Rates are estimates and may differ from your provider plan. Sarvam is shown in INR, Gemini in USD. Gemini transcript translation is included in its estimate. Actual token and character usage varies. Excludes GST.</p><div className="cost-source-links"><a href="https://docs.sarvam.ai/api/getting-started/pricing" target="_blank" rel="noreferrer">Sarvam pricing</a><a href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noreferrer">Gemini pricing</a></div></details><footer className="cost-estimate-footer"><span>Video estimates are saved in this browser for each project folder.</span><button type="button" onClick={closeCostEstimator}>Done</button></footer></section></div>}
      {progressProject && typeof document !== 'undefined' && createPortal(<WorkflowProgressDock project={progressProject} onClose={()=>setProgressProjectId(null)} />, document.body)}
      {notice && <div className="toast"><Check size={16}/><span>{notice}</span><button onClick={()=>setNotice('')} aria-label="Dismiss"><X size={15}/></button></div>}

      {modal && <div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget&&(!busy||canCancelSpeakerCheck))void closeNewProjectModal()}}><form className="create-modal" onSubmit={runAnalysis}>
        <button type="button" className="modal-close icon-btn" onClick={()=>{if(!busy||canCancelSpeakerCheck)void closeNewProjectModal()}} disabled={cancelingSpeakerCheck} aria-label="Close"><X size={18}/></button><div className="section-kicker">SARVAM DUBBING + AI QUALITY REVIEW</div><h2>{generationMode === 'sarvam' ? 'Generate a dub with Sarvam' : 'Review an existing dub'}</h2>
        <p className="modal-intro">{generationMode === 'sarvam' ? 'Upload your source once and choose one or more target languages for Sarvam.' : 'Upload the original video and the dubbed version you want to review.'}</p>

        <label className="field-label project-name-field">Video name <span className="automatic-field-badge">AUTOMATIC</span><input className="text-input" value={projectName} readOnly aria-readonly="true" /></label>
        {!projectFolderId && <label className="field-label">Save in folder<select value={projectFolderId} onChange={event=>setProjectFolderId(event.target.value)}><option value="">No folder</option>{folders.map(folder=><option key={folder.id} value={folder.id}>{folder.name}</option>)}</select></label>}
        <LanguagePicker
          sourceLanguage={source}
          sourceOptions={sourceLanguages}
          targetOptions={generationMode === 'sarvam' ? languages.filter(language => language !== source) : languages}
          selectedTargets={generationMode === 'sarvam' ? targetLanguages : [target]}
          targetMode={generationMode === 'sarvam' ? 'multiple' : 'single'}
          disabled={busy}
          onSourceChange={nextSource => {
            const nextTargets = targetLanguages.filter(language => nextSource === 'Auto-detect' || language !== nextSource);
            if (!nextTargets.length) nextTargets.push(languages.find(language => nextSource === 'Auto-detect' || language !== nextSource) || 'Tamil');
            setSource(nextSource);
            setTargetLanguages(nextTargets);
            setTarget(nextTargets[0]);
            setProjectName(`${nextSource} to ${nextTargets.join(', ')}`);
            if (preparedOriginalB2Key) {
              setSpeakerCount('');
              setSpeakerCountSource('');
              setSpeakerDetection(null);
              setSpeakerDetectionAttempted(false);
              setSpeakerDetectionError('');
            }
          }}
          onTargetsChange={nextTargets => {
            if (generationMode === 'sarvam') {
              setTargetLanguages(nextTargets);
              setProjectName(nextTargets.length ? `${source} to ${nextTargets.join(', ')}` : source);
              if (nextTargets.length) setTarget(nextTargets[0]);
            } else if (nextTargets[0]) {
              setTarget(nextTargets[0]);
              setProjectName(`${source} to ${nextTargets[0]}`);
            }
          }}
        />
        {generationMode === 'sarvam' && <div className="field-label">
          <label htmlFor="speaker-count">Number of speakers in the source audio</label>
          <input id="speaker-count" className="text-input" type="number" min="1" step="1" inputMode="numeric" value={speakerCount} onChange={event=>{setSpeakerCount(event.target.value);setSpeakerCountSource(event.target.value ? 'Manual' : '')}} placeholder="For example, 2"/>
          {speakerDetection && <>
            <div className="speaker-provider-results" role="group" aria-label="Choose a speaker-count result">
              <p>These are provider estimates, not ground truth. Choose one or enter the count manually; your selection is sent to Sarvam.</p>
              {(() => {
                const outcome = speakerDetection.deepgram;
                const result = outcome.result;
                return <section className="speaker-provider-result">
                  <b>Deepgram</b>
                  {result ? <>
                    {result.speakerCount > 0
                      ? <button type="button" className="secondary-btn" aria-pressed={speakerCountSource === 'Deepgram'} onClick={()=>chooseSpeakerEstimate('Deepgram', result)}>
                        Use Deepgram: {result.speakerCount} speaker{result.speakerCount === 1 ? '' : 's'}
                      </button>
                      : <small role="status">No speech turns were detected; this result cannot be selected.</small>}
                    <small>{result.segments.length} labeled speech turns · {result.model}{result.speakers.length ? ` · ${result.speakers.map(speaker=>`${speaker.id}: ${speaker.turnCount} turns, first at ${formatTime(speaker.firstSeenSeconds)}`).join('; ')}` : ''}{result.note ? ` · ${result.note}` : ''}</small>
                  </> : <small role="status">{outcome.error || 'No result returned.'}</small>}
                </section>;
              })()}
            </div>
            {speakerCountSource && <small role="status">Selected: {speakerCountSource}{speakerCount ? ` · ${speakerCount} speakers` : ''}. You can still edit the count above.</small>}
          </>}
          {speakerDetectionError && <small role="alert">Deepgram speaker detection could not complete: {speakerDetectionError} Enter the number manually; the next step will use your count.</small>}
          {!speakerDetection && !speakerDetectionError && <small>Deepgram estimates the number of speakers. You can choose its result or enter the count manually.</small>}
        </div>}
        <div className="video-upload-grid">
          <label className="upload-box">
            <input type="file" accept="video/*,audio/*" disabled={busy || Boolean(preparedOriginalB2Key)} onChange={e=>{setOriginalFile(e.target.files?.[0] ?? null);setPreflight(null);setSpeakerCount('');setSpeakerCountSource('');setSpeakerDetection(null);setSpeakerDetectionAttempted(false);setSpeakerDetectionError('')}}/>
            <span className="upload-icon"><Upload size={19}/></span>
            <b>{originalFile?.name || 'Choose original video'}</b>
            <small>{preparedOriginalB2Key ? 'Uploaded privately to Backblaze B2 · cancel and delete it before choosing another source' : originalFile ? `${(originalFile.size/1024/1024).toFixed(1)} MB · selected, not uploaded` : 'Source language audio/video'}</small>
            <span className="upload-formats"><FileAudio size={12}/> MP4, MOV, MP3, WAV</span>
          </label>
          {generationMode==='existing' && <label className="upload-box">
            <input type="file" accept="video/*,audio/*" onChange={e=>{setDubbedFile(e.target.files?.[0] ?? null);setPreflight(null)}}/>
            <span className="upload-icon"><FileAudio size={19}/></span>
            <b>{dubbedFile?.name || 'Choose dubbed video'}</b>
            <small>{dubbedFile ? `${(dubbedFile.size/1024/1024).toFixed(1)} MB · selected, not uploaded` : 'Target language audio/video'}</small>
            <span className="upload-formats"><FileAudio size={12}/> MP4, MOV, MP3, WAV</span>
          </label>}
        </div>
        <div className="privacy-note"><ShieldCheck size={15}/><span>{generationMode==='sarvam' ? source === 'Auto-detect' ? 'Sarvam will detect the source language. Enter the speaker count manually; transcript QA runs only if the detected language is supported by Saaras.' : !saarasQaLanguages.has(source) ? `Sarvam can dub ${source}, but Saaras transcript QA is not supported for it yet. The dub will still be saved; enter the speaker count manually.` : !deepgramSpeakerLanguages.has(source) ? `Deepgram speaker detection is unavailable for ${source}; enter the speaker count manually. Saaras and Gemini can review supported source languages.` : 'Deepgram estimates speakers; Saaras and Gemini review the audio. Provider usage may be billable.' : 'Sarvam Saaras transcribes both tracks. Gemini compares their meaning and listens for audible speech and audio-quality issues. A local scan also flags long freezes and black screens in the dub.'}</span></div>
        {preflight && <div className="preflight-card" role="status"><b>Preflight passed · {preflight.geminiModel} and B2 storage checked</b><span>{generationMode === 'sarvam' && speakerDetectionAttempted ? 'The source has been uploaded privately to B2. Review or correct the speaker count, then confirm to start Sarvam.' : 'Your media has not been uploaded or sent to Sarvam yet. Confirm below to continue.'}</span><span>Estimated B2 space needed: {(preflight.storage.requiredBytes/1024/1024).toFixed(1)} MB including reserve. Available: {(preflight.storage.availableBytes/1024/1024).toFixed(1)} MB.</span>{preflight.cleanupNeeded ? <span className="preflight-warning">Expired B2 files will be removed before the upload; active jobs and reports within their 7-day retention are kept.</span> : preparedOriginalB2Key ? <span>Storage preparation is complete; no further cleanup is needed.</span> : <span>No expired files need to be cleared.</span>}<small>{preflight.limitations} This check uses a small Gemini request; Sarvam credits are not checked or reserved. Check Sarvam Dashboard → Billing before confirming.</small></div>}
        {busy && !checkingReadiness && <div className="analysis-progress" role="status" aria-live="polite"><div className="progress-heading"><b>{analysisProgress.stage || 'Preparing your analysis'}</b><span>{Math.max(0, Math.min(100, analysisProgress.percent))}%</span></div><div className="progress-track" role="progressbar" aria-label="Analysis progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0, Math.min(100, analysisProgress.percent))}><span style={{width: `${Math.max(0, Math.min(100, analysisProgress.percent))}%`}} /></div><div className="progress-meta"><span>Elapsed {formatDuration(elapsedSeconds)}</span><b>{remainingEstimate(estimatedRange, elapsedSeconds)}</b></div><small>Time is an estimate; Sarvam dubbing, Saaras transcription, and Gemini review can take several minutes.</small></div>}
        {canCancelSpeakerCheck && <button type="button" className="secondary-btn speaker-cancel-button" onClick={()=>void closeNewProjectModal()} disabled={cancelingSpeakerCheck}>{cancelingSpeakerCheck ? 'Cancelling and deleting temporary upload…' : 'Cancel speaker check and delete upload'}</button>}
        <button className="primary-btn modal-submit" type="submit" disabled={busy}>{busy?<><span className="spinner"/> {checkingReadiness?'Checking providers…':analysisProgress.stage?.toLowerCase().includes('storage')?'Checking storage…':/speaker|diariz/i.test(analysisProgress.stage)?'Checking speakers…':generationMode==='sarvam'&&analysisProgress.percent<74?'Preparing / generating dubs…':'AI listening & comparing…'}</>:<>{preflight ? generationMode === 'sarvam' && !speakerDetectionAttempted ? (preflight.cleanupNeeded && !preparedOriginalB2Key ? 'Clear expired data & detect speakers' : 'Upload to B2 & detect speakers') : generationMode === 'sarvam' && speakerDetectionError ? 'Use manual count & start Sarvam' : preflight.cleanupNeeded && !preparedOriginalB2Key ? 'Clear expired data & start' : generationMode === 'sarvam' ? `Confirm ${speakerCount || 'speaker'} · ${targetLanguages.length} language${targetLanguages.length === 1 ? '' : 's'} & start` : 'Confirm & start job' : 'Check readiness first'} <ArrowRight size={15}/></>}</button>
      </form></div>}      {details && <div className={reportPage ? "report-page-backdrop" : "modal-backdrop"} onMouseDown={e=>{if(!reportPage&&e.target===e.currentTarget){setDetails(null);setReportPage(false)}}}><div className={reportPage ? "report-page-content detail-modal" : "detail-modal"}>{reportPage && <button type="button" className="report-back-button" onClick={()=>{setReportPage(false);setReportDeleteConfirmOpen(false);setDetails(null)}}><ArrowLeft size={16}/> Back to projects</button>}<button className="modal-close icon-btn" onClick={()=>{setDetails(null);setReportPage(false)}} aria-label="Close"><X size={18}/></button><div className="detail-topline"><span className="eyebrow-line"/> DUB VIDEO QA REPORT <span className={`status-pill${report?.findings.length ? ' mistake' : isQaReviewComplete(report) ? ' ready' : details.status==='Failed' || report ? ' failed' : ' in-progress'}`}><i/>{details.status==='Failed' && !report ? 'Failed' : report ? qaReportStatusLabel(report) : (details.isExample ? 'Example' : 'In progress')}</span><div className="archive-actions">{reportPage && !details.isExample && <div className="report-delete-control">{reportDeleteConfirmOpen ? <div className="report-delete-confirm" role="group" aria-label="Confirm project deletion"><span>Delete this project and its saved files?</span><button type="button" onClick={()=>setReportDeleteConfirmOpen(false)} disabled={deletingProjectId===details.jobId}>Cancel</button><button type="button" className="report-delete-confirm-action" onClick={()=>void deleteProject(details)} disabled={deletingProjectId===details.jobId}>{deletingProjectId===details.jobId?"Deleting…":"Delete permanently"}</button></div> : <button type="button" className="report-delete-button" onClick={()=>setReportDeleteConfirmOpen(true)}><Trash2 size={14}/>Delete project</button>}</div>}<button type="button" className="icon-btn" aria-label="Dub output actions" aria-expanded={archiveMenuOpen} onClick={()=>setArchiveMenuOpen(open=>!open)}><MoreHorizontal size={18}/></button>{archiveMenuOpen && <div className="archive-dropdown"><button type="button" onClick={()=>{setRenameProjectValue(details.title);setRenameProjectOpen(true);setArchiveMenuOpen(false)}}><Pencil size={14}/>Rename project</button>{report?.dubbedVideoUrl && <button type="button" onClick={archiveFullReportToB2} disabled={archiveBusy}><ExternalLink size={14}/>{archiveBusy ? 'Saving full report...' : report?.reportB2Key ? 'Ensure Backblaze B2 archive & clear Vercel' : b2Configured ? 'Archive full report to Backblaze B2 & clear Vercel' : 'Archive full report to Backblaze B2'}</button>}{!report?.dubbedVideoUrl && <span>No dubbed output is available.</span>}</div>}</div></div>{renameProjectOpen ? <form className="rename-project-form" onSubmit={saveProjectName}><label><span>Project name</span><input value={renameProjectValue} onChange={event=>setRenameProjectValue(event.target.value)} maxLength={120} required autoFocus /></label><div><button type="submit" disabled={renameProjectBusy}>{renameProjectBusy ? 'Saving…' : 'Save name'}</button><button type="button" onClick={()=>setRenameProjectOpen(false)} disabled={renameProjectBusy}>Cancel</button></div></form> : <h2>{details.title}</h2>}<p className="detail-language">{details.source} source <ArrowRight size={14}/> {details.target} dub <span>·</span> {details.date}</p>{details.status!=='Failed' && <div className="detail-explain">{details.isExample ? <span>This shared, read-only sample previews the project list. No customer video or report is attached.</span> : <span>{audioReviewSummary}</span>}</div>}<div className="detail-section-title"><b>{details.status==='Failed'?'Job failed':details.isExample ? 'Example preview' : 'Automated findings'}</b><span>{details.status==='Failed'?details.isExample ? 'No report attached' : 'QA report unavailable':`${report?.findings.length ?? 0} mistakes`}</span></div>{details.status==='Failed' && <div className="job-failure" role="alert"><AlertCircle size={18}/><div><b>{details.dubbedVideoUrl ? 'QA did not finish, but your dub is safe' : 'The dubbing job did not complete'}</b><p>{details.errorMessage || 'Open the project to load the failure details.'}</p></div></div>}{details.status==='Failed' && (details.originalVideoUrl || details.dubbedVideoUrl) && <div className="failed-dub-available"><div><b>Your original and saved dub are available</b><p>QA failed, but you can still watch and download the videos.</p></div><div className="failed-video-grid">{details.originalVideoUrl && <section><b>Original &middot; {details.source}</b><video controls preload="metadata" src={details.originalVideoUrl}/><a className="secondary-btn" href={details.originalVideoUrl} download={`${details.title.replace(/[^\w-]+/g, '-')}-${details.source.toLowerCase()}-original.mp4`}><ArrowDownToLine size={15}/> Download original</a></section>}{details.dubbedVideoUrl && <section><b>Sarvam dub &middot; {details.target}</b><video controls preload="metadata" src={details.dubbedVideoUrl}/><a className="secondary-btn" href={details.dubbedVideoUrl} download={`${details.title.replace(/[^\w-]+/g, '-')}-${details.target.toLowerCase()}-dub.mp4`}><ArrowDownToLine size={15}/> Download Sarvam dub</a></section>}</div></div>}{(report?.findings ?? []).map((issue,index)=><div className="detail-issue" key={`${issue.title}-${index}`}><div className={cx('severity-mark',issue.severity)}>{issue.severity==='critical'?<Zap size={14}/>:<Activity size={14}/>}</div><div><b>{issue.title}</b><p>{findingDetail(issue)}</p>{(issue.sourceQuote || issue.dubQuote) && <div className="finding-phrases">{issue.sourceQuote && <span><b>Source phrase</b> {issue.sourceQuote}</span>}{issue.dubQuote && <span><b>{issue.evidenceStatus === 'transcript-only' ? 'Dub transcript phrase' : 'Dub phrase heard'}</b> {issue.dubQuote}</span>}{issue.backTranslationQuote && <span><b>Gemini back-translation</b> {issue.backTranslationQuote}</span>}</div>}<small>{issue.category ?? issue.source ?? 'Transcript check'}{issue.source && issue.category ? ` | ${issue.source === 'Transcript checks' || issue.source === 'Gemini transcript cross-check' ? 'Transcript comparison' : issue.source === 'Gemini audio review' ? 'Audio review' : issue.source}` : ''}{issue.evidenceStatus ? ` · ${issue.evidenceStatus === 'cross-checked' ? 'audio and transcript checks found this' : issue.evidenceStatus === 'audio-only' ? 'flagged while listening to the audio' : issue.evidenceStatus === 'visual-only' ? 'possible video issue from local frame scan; check the dub clip' : 'transcript check only · listen to confirm'}` : ''}</small>{(findingTimeRange(issue,report?.originalSegments ?? [],'source').start!==undefined || findingTimeRange(issue,report?.dubbedSegments ?? [],'dub').start!==undefined) && <div className="finding-time-links">{findingTimeRange(issue,report?.originalSegments ?? [],'source').start!==undefined && <button title="Plays from 10 seconds before to 10 seconds after this finding" aria-label={playingClip === clipKey('source-review-video',findingTimeRange(issue,report?.originalSegments ?? [],'source').start!,findingTimeRange(issue,report?.originalSegments ?? [],'source').end) ? 'Pause source clip' : 'Play source clip'} onClick={()=>playSegment('source-review-video',findingTimeRange(issue,report?.originalSegments ?? [],'source').start!,findingTimeRange(issue,report?.originalSegments ?? [],'source').end,true)}>Source {issue.evidenceStatus === 'transcript-only' ? '~' : ''}{formatTime(findingTimeRange(issue,report?.originalSegments ?? [],'source').start!)}{issue.sourceEnd!==undefined ? `–${formatTime(findingTimeRange(issue,report?.originalSegments ?? [],'source').end!)}` : ''} {playingClip === clipKey('source-review-video',findingTimeRange(issue,report?.originalSegments ?? [],'source').start!,findingTimeRange(issue,report?.originalSegments ?? [],'source').end) ? <Pause size={11}/> : <Play size={11}/>}</button>}{findingTimeRange(issue,report?.dubbedSegments ?? [],'dub').start!==undefined && <button title="Plays from 10 seconds before to 10 seconds after this finding" aria-label={playingClip === clipKey('dub-review-video',findingTimeRange(issue,report?.dubbedSegments ?? [],'dub').start!,findingTimeRange(issue,report?.dubbedSegments ?? [],'dub').end) ? 'Pause dub clip' : 'Play dub clip'} onClick={()=>playSegment('dub-review-video',findingTimeRange(issue,report?.dubbedSegments ?? [],'dub').start!,findingTimeRange(issue,report?.dubbedSegments ?? [],'dub').end,true)}>Dub {issue.evidenceStatus === 'transcript-only' ? '~' : ''}{formatTime(findingTimeRange(issue,report?.dubbedSegments ?? [],'dub').start!)}{issue.dubEnd!==undefined ? `–${formatTime(findingTimeRange(issue,report?.dubbedSegments ?? [],'dub').end!)}` : ''} {playingClip === clipKey('dub-review-video',findingTimeRange(issue,report?.dubbedSegments ?? [],'dub').start!,findingTimeRange(issue,report?.dubbedSegments ?? [],'dub').end) ? <Pause size={11}/> : <Play size={11}/>}</button>}</div>}</div></div>)}{report && <><div className="audio-review-grid"><label><b>Original · {report.sourceLanguage}</b><video id="source-review-video" controls preload="metadata" src={report.originalVideoUrl ?? undefined} onPause={()=>setPlayingClip(null)} /></label>{report.dubbedVideoUrl ? <label><b>Dub &middot; {report.targetLanguage}</b><video id="dub-review-video" controls preload="metadata" src={report.dubbedVideoUrl ?? undefined} onPause={()=>setPlayingClip(null)} /></label> : <p className="no-timestamps">Dub media is no longer available.</p>}</div><details className="transcript-details" open><summary>Show transcript evidence (supporting evidence, not the verdict)</summary><div className="transcript-results"><div><b>{report.originalTranscriptionEngine || 'Source'} transcript · {report.sourceLanguage}</b><p>{report.originalTranscript}</p></div><div><b>{report.dubbedTranscriptionEngine || 'Dub'} transcript · {report.targetLanguage}</b><p>{report.dubbedTranscript}</p></div>{report.backTranslation && <div><b>Gemini back-translation of dub transcript to {report.sourceLanguage} (supporting comparison)</b><p>{report.backTranslation}</p></div>}</div>      </details></>}<div className="detail-actions">{report?.generatedBySarvam && sarvamEditorUrl && <a className="primary-btn" href={sarvamEditorUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={15}/> Edit in Sarvam Studio</a>}{report?.generatedBySarvam && report.dubbedVideoUrl && <a className="secondary-btn" href={report.dubbedVideoUrl} download={`${report.project.replace(/[^\w-]+/g, "-")}-${report.targetLanguage.toLowerCase()}-dub.mp4`}><ArrowDownToLine size={15}/> Download Sarvam dub</a>}{report?.dubbedVideoUrl && <button className="secondary-btn" onClick={archiveFullReportToB2} disabled={archiveBusy}><ExternalLink size={15}/>{archiveBusy ? 'Saving to Backblaze B2...' : report?.reportB2Key ? 'Ensure Backblaze B2 archive & clear Vercel' : b2Configured ? 'Archive full report to Backblaze B2' : 'Archive full report to Backblaze B2'}</button>}<button className="secondary-btn" onClick={exportReport}><ArrowDownToLine size={15}/> Export JSON report</button>{(details.status==='Failed' && (details.dubbedAvailable || details.dubbedVideoUrl || /QA request timed out|QA failed|QA returned/i.test(details.errorMessage || '')) ) && <button className="primary-btn" onClick={()=>void retrySavedDubQa(details)} disabled={retryingQaJobId===details.jobId}>{retryingQaJobId===details.jobId ? <><LoaderCircle className="spin" size={15}/> Starting QA retry...</> : <><Activity size={15}/>Retry QA with saved dub</>}</button>}{report?.generatedBySarvam && report.dubbedVideoUrl && details.status!=='Failed' && details.status!=='In progress' && <button className="primary-btn" onClick={()=>void retrySavedDubQa(details)} disabled={retryingQaJobId===details.jobId}><Activity size={15}/>Run QA again</button>}<button className="primary-btn" onClick={()=>{setDetails(null);setReportPage(false)}}><Check size={15}/> Done</button></div></div></div>}
    </ProductDashboardShell>
  );
}
