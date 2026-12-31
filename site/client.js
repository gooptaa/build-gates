// Search, the theme switch, the menu on small screens, and copy buttons.
// Without this file every page still reads and links the same.
const $ = selector => document.querySelector(selector);

$('#theme').addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('theme', theme);
});

$('#menu').addEventListener('click', () => {
  const open = document.body.classList.toggle('menu-open');
  $('#menu').setAttribute('aria-expanded', String(open));
});

for (const block of document.querySelectorAll('.code')) {
  const button = document.createElement('button');
  button.className = 'copy';
  button.textContent = 'Copy';
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText(block.querySelector('code').textContent);
    button.textContent = 'Copied';
    setTimeout(() => { button.textContent = 'Copy'; }, 1500);
  });
  block.append(button);
}

const input = $('#search');
const results = $('#results');
let index;

/** The sections with every word, a match in a heading before one in the text. */
function find(query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return index
    .map(section => {
      const title = section.title.toLowerCase();
      const text = section.text.toLowerCase();
      if (!words.every(word => title.includes(word) || text.includes(word) || section.page.toLowerCase().includes(word))) return undefined;
      const score = words.reduce((sum, word) => sum + (title.includes(word) ? 10 : 0) + (title.startsWith(word) ? 5 : 0), text.includes(query.toLowerCase()) ? 3 : 0);
      return { section, score };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8)
    .map(({ section }) => ({ section, word: words.find(word => section.text.toLowerCase().includes(word)) }));
}

input.addEventListener('input', async () => {
  index ??= await (await fetch('search.json')).json();
  const found = find(input.value.trim());
  results.replaceChildren(...found.map(({ section, word }) => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = section.url;
    const title = document.createElement('b');
    title.textContent = section.title;
    const page = document.createElement('small');
    page.textContent = section.page;
    const extract = document.createElement('span');
    const at = word ? section.text.toLowerCase().indexOf(word) : 0;
    const start = Math.max(0, at - 40);
    extract.textContent = `${start > 0 ? '…' : ''}${section.text.slice(start, start + 120)}`;
    link.append(title, page, extract);
    item.append(link);
    return item;
  }));
  if (found.length === 0 && input.value.trim()) {
    const item = document.createElement('li');
    item.textContent = 'Nothing found';
    results.append(item);
  }
  results.hidden = !input.value.trim();
});

document.addEventListener('keydown', event => {
  const links = [...results.querySelectorAll('a')];
  const at = links.indexOf(document.activeElement);
  const inSearch = document.activeElement === input || at >= 0;
  if (event.key === '/' && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) {
    event.preventDefault();
    input.focus();
  } else if (event.key === 'Escape' && inSearch) {
    results.hidden = true;
    input.focus();
  } else if (event.key === 'ArrowDown' && inSearch && links.length) {
    event.preventDefault();
    links[Math.min(at + 1, links.length - 1)].focus();
  } else if (event.key === 'ArrowUp' && at >= 0) {
    event.preventDefault();
    (links[at - 1] ?? input).focus();
  } else if (event.key === 'Enter' && document.activeElement === input && links.length) {
    links[0].click();
  }
});
document.addEventListener('click', event => {
  if (!event.target.closest('.search')) results.hidden = true;
});
