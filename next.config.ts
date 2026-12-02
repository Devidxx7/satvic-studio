import path from 'node:path';
import type { NextConfig } from 'next';
import { withWorkflow } from 'workflow/next';

const nextConfig: NextConfig = {
  outputFileTracingRoot: path.join(__dirname),
  serverExternalPackages: ['ffmpeg-static'],
  outputFileTracingIncludes: {
    // Next matches tracing keys by substring, so exclude nested routes from the FFmpeg bundle.
    '/api/analyze!(/**)': ['./node_modules/ffmpeg-static/ffmpeg*'],
    '/api/jobs/speakers!(/**)': ['./node_modules/ffmpeg-static/ffmpeg*'],
  },
};

export default withWorkflow(nextConfig);
