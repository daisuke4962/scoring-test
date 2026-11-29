// Flash times in the sync clip, in seconds. Irregular on purpose, so nobody can tap to a rhythm.
// All fall on frame boundaries at 30 fps.
export const MARKS = [4.0, 8.7, 12.3, 17.9, 21.4, 26.8, 30.2, 35.6, 39.1, 44.7, 48.3, 53.5];
export const CLIP_SECONDS = 60;
// Same window the real judging uses (packages/shared/src/judge.ts): 0.3 s before to 1.0 s after.
export const LEAD = 0.3;
export const TOLERANCE = 1.0;
