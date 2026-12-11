{
  const $ = (id) => document.getElementById(id);
  let theme = 'light';

  document.querySelectorAll('[data-theme-pick]').forEach((b) => {
    b.addEventListener('click', () => {
      theme = b.dataset.themePick;
      document.querySelectorAll('[data-theme-pick]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    });
  });

  function check(link) {
    let u;
    try { u = new URL(link); } catch (e) { return 'That does not look like a web link.'; }
    if (u.protocol !== 'https:') return 'The link should start with https://';
    if (!/(^|\.)dropbox(usercontent)?\.com$/i.test(u.hostname)) return 'This is not a Dropbox link. Other links may work if the site allows it.';
    if (!/\.(3dm|glb)$/i.test(u.pathname)) return 'The file should end in .3dm or .glb.';
    return '';
  }

  $('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const link = $('model').value.trim();
    const problem = check(link);
    const err = $('modelErr');
    err.textContent = problem;
    err.hidden = !problem;
    if (problem && !/Other links/.test(problem)) { $('out').hidden = true; return; }

    const q = new URLSearchParams();
    q.set('m', link);
    if ($('proj').value.trim()) q.set('t', $('proj').value.trim());
    if ($('client').value.trim()) q.set('c', $('client').value.trim());
    if (theme === 'dark') q.set('theme', 'dark');
    const url = new URL('index.html', location.href);
    url.search = q.toString();

    $('link').textContent = url.href;
    $('open').href = url.href;
    const edit = new URL(url.href);
    edit.searchParams.set('edit', '1');
    $('edit').href = edit.href;
    $('out').hidden = false;
  });

  $('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('link').textContent);
      $('copy').textContent = 'Copied';
    } catch (e) {
      $('copy').textContent = 'Select the link above and copy it';
    }
    setTimeout(() => { $('copy').textContent = 'Copy link'; }, 2000);
  });
}
