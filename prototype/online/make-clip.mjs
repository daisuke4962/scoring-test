// Makes the sync clip for the online prototype: 60 s, 1280x720, 30 fps.
// At each mark the whole screen flashes white for 0.2 s and a 1 kHz beep plays for 0.1 s.
// A running clock and frame number are burnt in, so a phone recording can be checked frame by frame.
//
//   node prototype/online/make-clip.mjs     -> prototype/online/out/sync-clip.mp4
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKS, CLIP_SECONDS } from './marks.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });

const flashOn = MARKS.map(m => `between(t,${m},${(m + 0.2).toFixed(2)})`).join('+');
const beepOn = MARKS.map(m => `between(t,${m},${(m + 0.1).toFixed(2)})`).join('+');
const font = "fontfile='C\\:/Windows/Fonts/consola.ttf'";

const video = [
  `color=c=0x202020:s=1280x720:r=30:d=${CLIP_SECONDS}`,
  `drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='${flashOn}'`,
  `drawtext=${font}:text='%{pts\\:hms}':fontsize=96:fontcolor=0x30c0ff:x=(w-tw)/2:y=250`,
  `drawtext=${font}:text='frame %{frame_num}':fontsize=48:fontcolor=0x30c0ff:x=(w-tw)/2:y=380`,
  `drawtext=${font}:text='SYNC CLIP - tap on each flash':fontsize=32:fontcolor=0x909090:x=(w-tw)/2:y=620`,
].join(',');
const audio = `aevalsrc=exprs='0.5*sin(2*PI*1000*t)*(${beepOn})':s=48000:d=${CLIP_SECONDS}`;

const args = [
  '-y', '-hide_banner', '-loglevel', 'error',
  '-f', 'lavfi', '-i', video,
  '-f', 'lavfi', '-i', audio,
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'medium', '-crf', '20', '-g', '30',
  '-c:a', 'aac', '-b:a', '128k',
  '-movflags', '+faststart', '-shortest',
  join(out, 'sync-clip.mp4'),
];
const r = spawnSync('ffmpeg', args, { stdio: 'inherit' });
if (r.status !== 0) { console.error('ffmpeg failed'); process.exit(1); }
console.log('wrote', join(out, 'sync-clip.mp4'));
console.log('marks (s):', MARKS.join(', '));
