import type { JoinAddress, JudgeSettings, Mark, Question, TunnelInfo, VideoInfo } from '@scoring-test/shared';

export interface Info {
  session: string;
  appVersion: string;
  addresses: JoinAddress[];
  videos: VideoInfo[];
  settings: JudgeSettings;
  current: Question | null;
  group: number;
  online: boolean;      // the online link is wanted (see tunnel for whether it is open)
  tunnel: TunnelInfo;
}

/** Saved marks for one clip, plus its length once any screen has read it. */
export interface MarksEntry { duration: number | null; marks: Mark[] }
