const panel = document.getElementById('panel');
const log = (line) => (document.getElementById('log').textContent += `${new Date().toLocaleTimeString()}  ${line}\n`);
const open = (url) => {
  panel.src = url;
  log(`opening ${url}`);
};
document.getElementById('site').addEventListener('change', (e) => open(e.target.value));
document.getElementById('go').addEventListener('click', () => {
  const typed = document.getElementById('address').value.trim();
  if (typed) open(/^https?:/.test(typed) ? typed : `https://${typed}`);
});
const ask = (message, transfer) => {
  let answered = false;
  const heard = (e) => {
    if (e.source !== panel.contentWindow || e.data?.rtReply !== message.rt) return;
    answered = true;
    window.removeEventListener('message', heard);
    log(`${message.rt}: ${typeof e.data.result === 'string' ? e.data.result : JSON.stringify(e.data.result)}`);
  };
  window.addEventListener('message', heard);
  panel.contentWindow.postMessage(message, '*', transfer ?? []);
  setTimeout(() => {
    if (answered) return;
    window.removeEventListener('message', heard);
    log(`${message.rt}: no answer from the panel (the page is not one of the AI sites, or has not loaded)`);
  }, 2500);
};
document.getElementById('type').addEventListener('click', () => ask({ rt: 'type', text: document.getElementById('passage').value }));
document.getElementById('where').addEventListener('click', () => ask({ rt: 'where' }));

// A one-page PDF made here, saying one line, so that "what does the file say?" has a checkable answer.
const testPdf = () => {
  const text = 'Research Tree trial file. The secret word is marmalade.';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    null,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  const stream = `BT /F1 18 Tf 72 700 Td (${text}) Tj ET`;
  objects[3] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  let out = '%PDF-1.4\n';
  const at = [];
  objects.forEach((body, i) => {
    at.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(out).buffer;
};
document.getElementById('attach').addEventListener('click', () => {
  const data = testPdf();
  ask({ rt: 'attach', name: 'trial.pdf', type: 'application/pdf', data }, [data]);
});
panel.addEventListener('load', () => log('the panel loaded a page'));
chrome.runtime.sendMessage('allow').then(() => open(document.getElementById('site').value));
