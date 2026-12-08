// What a passage, or a panel, sits under: the paper or page being read, and each discussion on the
// way down to it. A web agent opened from there is handed these as files, so that it knows what
// is being talked about.

import { db } from './db';
import { AGENT_SITE } from './layout';
import type { TreeNode } from './types';

export interface ReadingFile {
  name: string;
  type: string;
  data: ArrayBuffer;
}

/**
 * The files for an agent opened from the panel `fromId`: nearest first, at most three. The climb
 * ends at what is being read; the page a paper's link was on is not part of the paper, and is not
 * given. `attached` says, in words for the agent, what the files are ('' when there are none).
 */
export async function readingFiles(byId: Map<string, TreeNode>, fromId: string): Promise<{ files: ReadingFile[]; reading: string; attached: string }> {
  const files: ReadingFile[] = [];
  let reading = '';
  for (let cur = byId.get(fromId); cur && files.length < 3 && !reading; cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    if (!cur.doc && !cur.web) continue;
    const title = cur.doc?.title ?? cur.web?.title ?? cur.title ?? 'document';
    const link = cur.web?.url ?? cur.doc?.url ?? '';
    const kept = cur.doc?.fingerprint ? await db.files.get(cur.doc.fingerprint) : cur.web?.url ? await db.files.get(`web:${cur.web.url}`) : undefined;
    const safe = title.replace(/[^\p{L}\p{N} ._-]/gu, ' ').trim().slice(0, 60) || 'document';
    if (kept?.data?.byteLength) files.push({ name: `${safe}.pdf`, type: 'application/pdf', data: kept.data });
    else if (kept?.text?.length) files.push({ name: `${safe}.txt`, type: 'text/plain', data: new TextEncoder().encode(`${title}\n${link}\n\n${kept.text.join('\n\n')}`).buffer as ArrayBuffer });
    if (!(cur.web && AGENT_SITE.test(cur.web.url))) reading = title;
  }
  const attached =
    files.length > 1 ? `The attached files are what I am reading ("${reading}") and the discussion that led here. ` : files.length ? `The attached file is what I am reading. ` : '';
  return { files, reading, attached };
}
