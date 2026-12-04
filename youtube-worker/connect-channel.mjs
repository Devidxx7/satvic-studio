import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { chromium } from 'playwright';

const channelId = process.argv[2];
const channels = new Set(['satvic-movement', 'satvic-yoga', 'satvic-youth', 'satvic-food']);
if (!channels.has(channelId)) {
  console.error('Usage: npm run connect-channel -- satvic-movement|satvic-yoga|satvic-youth|satvic-food');
  process.exit(1);
}

const profilesRoot = path.resolve(process.env.YOUTUBE_PROFILE_DIR || './data/profiles');
const profilePath = path.join(profilesRoot, channelId);
await mkdir(profilePath, { recursive: true, mode: 0o700 });
console.log(`Opening YouTube Studio for ${channelId}. Sign in, switch to the correct channel, and open its Studio page.`);
console.log('Complete Google sign-in and any verification yourself. This tool does not bypass login challenges.');

const context = await chromium.launchPersistentContext(profilePath, {
  headless: false,
  acceptDownloads: false,
});
const page = context.pages()[0] || await context.newPage();
await page.goto('https://studio.youtube.com', { waitUntil: 'domcontentloaded' });

const prompt = readline.createInterface({ input: stdin, output: stdout });
await prompt.question('When the correct channel is open in YouTube Studio, press Enter here to attach it: ');
prompt.close();
const studioChannelId = new URL(page.url()).pathname.match(/\/channel\/(UC[\w-]+)/)?.[1];
if (!studioChannelId) {
  await context.close();
  throw new Error('Could not identify the selected YouTube channel. Keep Studio open on its channel page and run the setup again.');
}

await writeFile(
  path.join(profilePath, 'satvic-channel.json'),
  JSON.stringify({ channelId, studioChannelId, connectedAt: new Date().toISOString() }, null, 2),
  { mode: 0o600 },
);
await context.close();
console.log(`Connected ${channelId} to YouTube channel ${studioChannelId}. Browser login data stays in ${profilePath}.`);
