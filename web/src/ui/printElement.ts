/** Print a document in an isolated frame, without printing the CRM navigation. */
let previous: HTMLIFrameElement | null = null;
export async function printElement(element: HTMLElement, title: string, css: string): Promise<void> {
  previous?.remove();
  const frame = document.createElement('iframe');
  previous = frame;
  frame.title = 'Документ для печати';
  frame.style.cssText = 'position:fixed;bottom:0;left:0;width:1px;height:1px;border:0;opacity:0;pointer-events:none';
  const escape = (s: string) => s.replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]!));
  const styles = [...document.querySelectorAll('link[rel="stylesheet"],style')].map(e => e.outerHTML).join('');
  const ready = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Не удалось подготовить печать. Повторите попытку.')), 15000);
    frame.onload = () => { clearTimeout(timeout); resolve(); };
  });
  frame.srcdoc = `<!doctype html><html lang="ru"><head><meta charset="UTF-8"><base href="${escape(document.baseURI)}"><title>${escape(title)}</title>${styles}<style>html,body{margin:0!important;padding:0!important;background:white!important;color:black!important;position:static!important;overflow:visible!important;height:auto!important;width:auto!important;}*{box-sizing:border-box;} ${css}</style></head><body>${element.outerHTML}</body></html>`;
  document.body.appendChild(frame);
  try {
    await ready;
    await frame.contentDocument?.fonts.ready;
    const win = frame.contentWindow;
    if (!win) throw new Error('Окно печати недоступно.');
    win.addEventListener('afterprint', () => setTimeout(() => { frame.remove(); if (previous === frame) previous = null; }, 500), { once: true });
    win.focus(); win.print();
  } catch (error) { frame.remove(); if (previous === frame) previous = null; throw error; }
}
