const $ = (id) => document.getElementById(id);
function keyInfo(text, cls = '') { $('keyInfo').textContent = text; $('keyInfo').className = cls; }

function show(s) {
  $('link').value = s.link || '';
  $('copy').disabled = !s.link;
  $('linkInfo').textContent = s.linkError || (s.link ? 'Ready. Your friend opens it in Chrome or Edge.' : 'Creating a private link. This can take up to a minute.');
  $('linkInfo').className = s.linkError ? 'bad' : '';
  $('remove').disabled = !s.hasKey;
}
window.settings.onState(show);
window.settings.call('state').then((s) => {
  show(s);
  keyInfo(s.hasKey ? 'A key is saved. AI features are ready.' : 'No key saved. Your friend can still help you without AI.', s.hasKey ? 'good' : '');
});

$('copy').onclick = async () => {
  await window.settings.call('copy-link');
  $('copy').textContent = 'Copied';
  setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500);
};
$('save').onclick = async () => {
  const key = $('key').value.trim();
  if (!key) { keyInfo('Paste a key first.', 'bad'); return; }
  $('save').disabled = true;
  keyInfo('Checking the key…');
  const r = await window.settings.call('save-key', key);
  $('save').disabled = false;
  if (r.ok) $('key').value = '';
  keyInfo(r.ok ? 'Key saved. AI features are ready.' : r.error, r.ok ? 'good' : 'bad');
};
$('key').onkeydown = (e) => { if (e.key === 'Enter') $('save').click(); };
$('remove').onclick = async () => { await window.settings.call('remove-key'); keyInfo('Key removed. AI is off.'); };
for (const id of ['getKey', 'notes', 'reports', 'hide', 'quit']) $(id).onclick = () => window.settings.call(id);
