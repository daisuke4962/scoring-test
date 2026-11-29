// Online mode plays each clip from its YouTube copy. The instructor pastes whatever link YouTube
// gave them; this pulls the 11-character video ID out of it.

const ID = /^[A-Za-z0-9_-]{11}$/;

/**
 * The video ID in a YouTube link, or in a bare ID. '' when there is none.
 * Accepts watch?v=, youtu.be/, shorts/, embed/ and live/ links, with or without extra parameters.
 */
export function parseYoutubeId(input: string): string {
  const s = input.trim();
  if (ID.test(s)) return s;
  let url: URL;
  try { url = new URL(/^[a-z]+:\/\//i.test(s) ? s : 'https://' + s); } catch { return ''; }
  const host = url.hostname.replace(/^(www\.|m\.|music\.)/, '');
  let id = '';
  if (host === 'youtu.be') id = url.pathname.split('/')[1] ?? '';
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    const v = url.searchParams.get('v');
    if (v) id = v;
    else {
      const [kind, rest] = url.pathname.split('/').filter(Boolean);
      if (['shorts', 'embed', 'live', 'v'].includes(kind ?? '')) id = rest ?? '';
    }
  }
  return ID.test(id) ? id : '';
}
