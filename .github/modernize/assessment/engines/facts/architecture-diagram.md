# Architecture Diagram

Satvic Studio is a Next.js application that accepts source and dubbed video, orchestrates optional Sarvam dubbing, and produces transcript, audio, and video QA findings. Supabase owns identity and job history; private object storage holds media, checkpoints, and reports.

## Application Architecture

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart TD
    subgraph Client["Client Layer"]
        Browser["Satvic Studio browser"]
        Auth["Google sign-in"]
    end
    subgraph App["Application Layer - Next.js 15"]
        UI["Dashboard and review UI"]
        Routes["Job, preflight, media, and QA routes"]
        Workflow["Vercel Workflow"]
        Analyze["Transcript, audio, and video QA"]
        FFmpeg["Local FFmpeg media processing"]
    end
    subgraph Data["Data and Storage"]
        Supabase[("Supabase Auth and Postgres")]
        Blob[("Private Vercel Blob")]
        B2[("Backblaze B2 archive")]
    end
    subgraph Providers["External Providers"]
        Sarvam["Sarvam dubbing and Saaras"]
        Gemini["Google Gemini"]
        Deepgram["Deepgram Nova-3"]
        Gmail["Gmail notifications"]
    end
    Browser -->|"HTTPS"| UI
    Auth -->|"OAuth session"| Supabase
    UI -->|"authenticated requests"| Routes
    Routes -->|"job state and access"| Supabase
    Routes -->|"private media and reports"| Blob
    Routes -->|"start generated job"| Workflow
    Workflow -->|"create, poll, and export dub"| Sarvam
    Workflow -->|"call QA after saved export"| Analyze
    Analyze -->|"read source and dub"| Blob
    Analyze -->|"timestamped transcripts"| Sarvam
    Analyze -->|"transcript and audio review"| Gemini
    Analyze -->|"local frame scan"| FFmpeg
    Routes -->|"speaker estimates"| Deepgram
    Routes -->|"start, completion, and failure"| Gmail
    Routes -->|"optional archive and streaming"| B2
    Analyze -->|"checkpoint and report"| Blob
    Analyze -->|"persist progress and outcome"| Supabase
```

### Technology Stack Summary

| Layer | Technology | Version | Purpose |
|---|---|---:|---|
| Web application | Next.js App Router, React, TypeScript | 15, 19, 5 | Server-rendered UI, authenticated routes, and API handlers |
| Durable orchestration | Vercel Workflow | 5 | Run generated dubbing, polling, QA handoff, retry, and notifications |
| Identity and job data | Supabase Auth and Postgres | Supabase JS 2 | Google OAuth, profiles, folders, job history, and row-level access |
| Object storage | Vercel Blob | 2 | Private source/dub video, QA report, and resumable QA checkpoint |
| Optional archive | Backblaze B2 through AWS S3 SDK | AWS SDK 3 | Long-term private report and media archive |
| Speech and dubbing | Sarvam dubbing and Saaras v4 | API | Generate dubbed video and timestamped source/dub transcripts |
| AI review | Google Gemini | Configured model | Speaker estimate, transcript comparison, and direct audio review |
| Speaker estimate | Deepgram Nova-3 | API | Independent source-speaker estimate in generated mode |
| Local media checks | FFmpeg static | 5 | Extract audio and scan the dubbed video for freezes and black screens |
| Notifications | Nodemailer with Gmail | Nodemailer 10 | Email job start, completion, and failure to the signed-in user |

### Data Storage & External Services

Supabase stores authenticated profiles, folders, and `qa_jobs` state. Private Vercel Blob stores the original and dubbed media, transient QA checkpoints, and final report; optional B2 archival copies media and report assets before Blob cleanup. Generated jobs call Sarvam for dubbing and export, then the current QA route separately submits both source and dub audio to Saaras v4. Gemini performs transcript and audio reviews, Deepgram supplies the second speaker-count estimate before generated dubbing, and local FFmpeg performs the dubbed-video frame scan. Gmail sends workflow notifications.

### Key Architectural Decisions

- Generated dubbing runs in a durable Vercel Workflow; the saved dub is persisted before QA, allowing QA-only retry without creating another dub.
- QA checkpoints preserve transcript job IDs and completed review chunks so transient timeouts can resume instead of restarting completed work.
- The current workflow consumes Sarvam's video export and starts Saaras transcription for both tracks; it does not visibly consume a transcript bundled with the dubbing result. Verify equivalent text, language, and timestamp coverage before changing this behavior.

## Component Relationships

<!-- mermaid-checked: no \n, no em-dash/en-dash, no {} in labels, subgraphs are id["label"], arrows are -->|"label"|, all subgraphs closed by end, ids unique -->
```mermaid
flowchart LR
    subgraph PresentationLayer["Presentation"]
        cDashboard["Dashboard and report UI"]
        cAuth["Supabase server auth"]
    end
    subgraph ApiLayer["Application routes"]
        cMiddleware["Role and session middleware"]
        cPreflight["Job preflight route"]
        cJobs["Jobs and retry routes"]
        cAnalyze["Analyze route"]
    end
    subgraph WorkflowLayer["Workflow services"]
        cWorkflow["Dubbing workflow"]
        cProgress["QA progress and checkpoints"]
        cReview["Transcript review helpers"]
        cStatus["Review status rules"]
    end
    subgraph DataLayer["Persistence and integrations"]
        cDb["Supabase admin and user clients"]
        cBlob["Private Blob media and report"]
        cEmail["Gmail notification service"]
        cMedia["FFmpeg extraction and scan"]
    end
    cDashboard -->|"session and job requests"| cMiddleware
    cMiddleware -->|"authenticated user"| cAuth
    cDashboard -->|"check limits and providers"| cPreflight
    cDashboard -->|"create, poll, archive, retry"| cJobs
    cPreflight -->|"validate active jobs"| cDb
    cJobs -->|"persist and read history"| cDb
    cJobs -->|"start durable run"| cWorkflow
    cWorkflow -->|"call QA with saved media"| cAnalyze
    cAnalyze -->|"read inputs and save report"| cBlob
    cAnalyze -->|"save QA progress"| cProgress
    cProgress -->|"checkpoint references"| cDb
    cAnalyze -->|"compare transcript evidence"| cReview
    cAnalyze -->|"extract audio and scan video"| cMedia
    cAnalyze -->|"write review outcome"| cDb
    cWorkflow -->|"send job notifications"| cEmail
    cDashboard -->|"derive Ready, Mistake, Failed"| cStatus
```

### Component Inventory

| Component | Layer | Type | Responsibility |
|---|---|---|---|
| Dashboard and report UI | Presentation | React client components | Select mode and files, follow status, inspect transcript and timestamped findings, mark human review |
| Supabase server auth | Presentation | Server client | Resolve the signed-in user and session |
| Role and session middleware | Application routes | Next.js middleware | Enforce sign-in and Video Dubbing Manager access for protected routes |
| Job preflight route | Application routes | API route | Check configuration, size, duration, and storage before upload |
| Jobs and retry routes | Application routes | API routes | Create and retrieve jobs, restore report/media, and start QA-only retries |
| Analyze route | Application routes | API route | Load media, transcribe both tracks, review evidence, persist report and status |
| Dubbing workflow | Workflow services | Durable workflow | Run Sarvam dubbing/export, save the dub, invoke QA, update job state, and notify |
| QA progress and checkpoints | Workflow services | Checkpoint logic | Persist transcript job IDs and completed review work for timeout recovery |
| Transcript review helpers | Workflow services | QA utilities | Validate transcript quotes, map evidence to timed segments, and support finding comparison |
| Review status rules | Workflow services | Status utility | Distinguish findings, completed review, incomplete coverage, and human review queue state |
| Supabase admin and user clients | Data layer | Persistence clients | Store access-controlled job, profile, folder, and progress data |
| Private Blob media and report | Data layer | Object storage | Store uploaded videos, generated dub, QA checkpoint, and final report |
| Gmail notification service | Data layer | Email integration | Send job lifecycle notifications |
| FFmpeg extraction and scan | Data layer | Local media processing | Extract audio and detect long frozen sections or black screens in dubbed video |
