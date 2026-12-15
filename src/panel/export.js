import { readFile } from 'node:fs/promises';

// Script data must never terminate its own element. Use a replacement function
// so strings like "$&" and "$'" stay literal. Exports contain no file bytes.
export async function treePage(tree) {
  const template = await readFile(new URL('./tree.html', import.meta.url), 'utf8');
  const data = JSON.stringify(tree).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026');
  return template.replace(/(<script id="snapshot" type="application\/json">)[\s\S]*?(<\/script>)/,
    (_, start, end) => start + data + end);
}
