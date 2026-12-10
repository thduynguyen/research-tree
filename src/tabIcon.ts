// The picture a session's tab carries in the browser's list of tabs: the icon of the site the
// session reads, with the app's own mark in its corner. A session that reads no site (a PDF from
// the computer, a note) gets its title's first letter on a colour of its own instead. With every
// tab carrying the app's icon alone, the sessions could not be told apart at a glance.

/* eslint-disable @typescript-eslint/no-explicit-any */
const api = (globalThis as any).chrome;

const SIZE = 64;
const SEEN = 'rt-site-icon:'; // the icon a site's own page names, by host
const MADE = 'rt-tab-icon:'; // the finished picture, by host, so a tab has it at once the next time

const hostOf = (url: string | undefined): string | null => {
  try {
    const at = new URL(url ?? '');
    return /^https?:$/.test(at.protocol) ? at.host : null;
  } catch {
    return null;
  }
};

/** Run in a page: the address of the icon it names for itself, the largest if it names several. */
export const PAGE_ICON = `(() => {
  const all = [...document.querySelectorAll('link[rel~="icon"]')].filter((l) => l.href);
  const size = (l) => (/svg/.test(l.type || l.href) ? 512 : parseInt((l.getAttribute('sizes') || '').split('x')[0], 10) || 16);
  all.sort((a, b) => size(b) - size(a));
  return all.length ? all[0].href : '';
})()`;

/** Remembers the icon a page names for itself, for the tabs of sessions that read that site. */
export function noteSiteIcon(page: string, icon: unknown) {
  const host = hostOf(page);
  if (!host || typeof icon !== 'string' || !/^https?:/.test(icon)) return;
  try {
    if (localStorage.getItem(SEEN + host) === icon) return;
    localStorage.setItem(SEEN + host, icon);
    localStorage.removeItem(MADE + host);
  } catch {
    return;
  }
  window.dispatchEvent(new Event('rt-site-icon'));
}

const picture = (src: string) =>
  new Promise<HTMLImageElement>((done, fail) => {
    const img = new Image();
    img.onload = () => (img.naturalWidth ? done(img) : fail(new Error('empty')));
    img.onerror = () => fail(new Error('unreadable'));
    img.src = src;
  });

/** A site's icon, fetched as the extension (which may read any site) so that it can be drawn and read back. */
async function fetched(url: string): Promise<HTMLImageElement> {
  const got = await fetch(url, { credentials: 'omit' });
  if (!got.ok) throw new Error(String(got.status));
  const blob = await got.blob();
  if (!blob.size || /html|json/.test(blob.type)) throw new Error('not a picture');
  const local = URL.createObjectURL(blob);
  try {
    return await picture(local);
  } finally {
    URL.revokeObjectURL(local);
  }
}

function hue(text: string) {
  let h = 0;
  for (const c of text) h = (h * 31 + c.codePointAt(0)!) % 360;
  return h;
}

function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, side: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, side, side, r);
}

/** The finished picture: what the session reads, large, and the app's mark small in the lower right corner. */
async function compose(site: HTMLImageElement | null, title: string): Promise<string> {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;
  const main = 52;
  if (site) {
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(site, 0, 0, main, main);
  } else {
    rounded(ctx, 0, 0, main, 12);
    ctx.fillStyle = `hsl(${hue(title)} 55% 45%)`;
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.font = '600 36px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const letter = [...title.trim()].find((c) => /[\p{L}\p{N}]/u.test(c)) ?? '•';
    ctx.fillText(letter.toUpperCase(), main / 2, main / 2 + 2);
  }
  try {
    const mark = await picture(api.runtime.getURL('icon48.png'));
    const side = 30;
    const at = SIZE - side;
    // A clear ring around the mark keeps it apart from the icon under it.
    ctx.globalCompositeOperation = 'destination-out';
    rounded(ctx, at - 3, at - 3, side + 6, 9);
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(mark, at, at, side, side);
  } catch {
    // Without the mark the picture still tells the sessions apart.
  }
  return canvas.toDataURL('image/png');
}

function show(href: string) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  if (link.href !== href) link.href = href;
}

let wanted = '';

/**
 * Gives this tab its picture. `reading` is the address the session's first panel reads, if it
 * reads one; with none (Home), the tab keeps the app's own icon.
 */
export async function setTabIcon(session: { title: string; reading?: string } | null) {
  if (!session) {
    wanted = '';
    return show(api.runtime.getURL('icon48.png'));
  }
  const host = hostOf(session.reading);
  const key = host ?? `letter:${session.title}`;
  wanted = key;
  if (host) {
    const made = localStorage.getItem(MADE + host);
    if (made) return show(made);
  }
  let site: HTMLImageElement | null = null;
  if (host) {
    const named = localStorage.getItem(SEEN + host);
    for (const from of [named, `https://${host}/favicon.ico`]) {
      if (!from) continue;
      site = await fetched(from).catch(() => null);
      if (site) break;
    }
  }
  const made = await compose(site, session.title).catch(() => null);
  if (!made || wanted !== key) return;
  show(made);
  if (host && site) {
    try {
      localStorage.setItem(MADE + host, made);
    } catch {
      // No room to keep it: it is made again the next time.
    }
  }
}
