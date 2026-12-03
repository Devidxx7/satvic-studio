'use client';

import { CalendarDays, CheckCircle2 } from 'lucide-react';
import { pendingHumanReviewProjects } from '@/lib/qa/review-status';

type ReviewProject = {
  title: string;
  source: string;
  target: string;
  status: 'Mistake' | 'Ready' | 'In progress' | 'Failed' | 'Example';
  jobId?: string;
  folderId?: string;
  reviewed?: boolean;
  readOnly?: boolean;
  isExample?: boolean;
};

type Props = { projects: ReviewProject[]; folderId: string };

function dateKey(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export default function FolderReviewCalendarCard({ projects, folderId }: Props) {
  const today = new Date();
  const todayKey = dateKey(today);
  const pendingProjects = pendingHumanReviewProjects(projects, folderId);
  const firstWeekday = new Date(today.getFullYear(), today.getMonth(), 1).getDay();
  const daysInMonth = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
  const todayLabel = today.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

  return <article className="folder-review-calendar" aria-label="Reviews remaining in this folder">
    <header className="folder-review-heading">
      <span className="folder-review-icon"><CalendarDays size={17}/></span>
      <div><span className="folder-review-kicker">FOLDER REVIEW</span><h2>Reviews left today</h2></div>
      <span className="folder-review-count" aria-label={`${pendingProjects.length} reviews left`}>{pendingProjects.length}</span>
    </header>
    <div className="folder-review-month" aria-hidden="true">
      {today.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
    </div>
    <div className="folder-review-grid" role="grid" aria-label={`${today.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })} review calendar`}>
      {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((day, index) => <span className="folder-review-weekday" key={`${day}-${index}`} role="columnheader">{day}</span>)}
      {Array.from({ length: firstWeekday }, (_, index) => <span className="folder-review-spacer" key={`blank-${index}`} aria-hidden="true"/>)}
      {Array.from({ length: daysInMonth }, (_, index) => {
        const day = index + 1;
        const date = new Date(today.getFullYear(), today.getMonth(), day);
        const isToday = dateKey(date) === todayKey;
        return <span className={`folder-review-day${isToday ? ' today' : ''}`} key={day} role="gridcell" aria-label={`${date.toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}${isToday ? `, ${pendingProjects.length} reviews left today` : ''}`}>
          <span>{day}</span>{isToday && pendingProjects.length > 0 && <i>{pendingProjects.length > 9 ? '9+' : pendingProjects.length}</i>}
        </span>;
      })}
    </div>
    <section className="folder-review-queue" aria-label={`${pendingProjects.length} projects awaiting review`}>
      <div className="folder-review-day-heading"><b>{todayLabel}</b><span>{pendingProjects.length} remaining</span></div>
      {pendingProjects.length ? <ul>{pendingProjects.map((project, index) => <li key={project.jobId || `${project.title}-${project.source}-${project.target}-${index}`}>
        <span><b>{project.title}</b><small>{project.source} → {project.target}</small></span><i>Review</i>
      </li>)}</ul> : <div className="folder-review-empty"><CheckCircle2 size={18}/><span>All reviews in this folder are complete.</span></div>}
    </section>
  </article>;
}
