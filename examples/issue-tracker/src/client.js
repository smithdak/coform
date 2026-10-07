const storageKey = 'coform.issue-tracker@1';
const elements = Object.fromEntries(['new-issue', 'issue-title', 'search', 'status', 'summary', 'issue-list', 'empty', 'notice'].map(id => [id, document.getElementById(id)]));
let issues = [];
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
  if (Array.isArray(saved)) issues = saved.filter(issue => issue && typeof issue.id === 'string' && /^[a-f0-9-]{36}$/.test(issue.id) && typeof issue.title === 'string' && issue.title.length > 0 && issue.title.length <= 120 && typeof issue.done === 'boolean').slice(0, 500);
} catch { elements.notice.textContent = 'Saved issues could not be read. You can still use this tracker.'; }
let editing;
function save() {
  try { localStorage.setItem(storageKey, JSON.stringify(issues)); elements.notice.textContent = 'Changes saved in this browser.'; }
  catch { elements.notice.textContent = 'Changes could not be saved. Keep this page open and copy anything important.'; }
}
function button(text, label, action) {
  const element = document.createElement('button'); element.type = 'button'; element.textContent = text;
  element.className = 'secondary'; element.setAttribute('aria-label', label); element.addEventListener('click', action); return element;
}
function render() {
  const query = elements.search.value.toLocaleLowerCase(); const filter = elements.status.value;
  const visible = issues.filter(issue => issue.title.toLocaleLowerCase().includes(query) && (filter === 'all' || (filter === 'done') === issue.done));
  elements.summary.textContent = `${issues.filter(issue => !issue.done).length} open · ${issues.filter(issue => issue.done).length} done`;
  elements.empty.hidden = visible.length > 0;
  elements.empty.textContent = issues.length ? 'No issues match your search.' : 'No issues yet. Add your first one above.';
  elements['issue-list'].replaceChildren();
  for (const issue of visible) {
    const row = document.createElement('li'); row.className = `issue${issue.done ? ' done' : ''}`;
    if (editing === issue.id) {
      const form = document.createElement('form'); form.className = 'edit-form';
      const label = document.createElement('label'); label.textContent = 'Edit issue title'; label.htmlFor = `edit-${issue.id}`;
      const input = document.createElement('input'); input.id = label.htmlFor; input.value = issue.title; input.maxLength = 120; input.required = true;
      const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = 'Save issue';
      const cancel = button('Cancel', 'Cancel editing', () => { editing = undefined; render(); });
      form.append(label, input, submit, cancel); form.addEventListener('submit', event => {
        event.preventDefault(); const title = input.value.trim(); if (!title) { input.focus(); return; }
        issue.title = title; editing = undefined; save(); render();
        elements['issue-list'].querySelector(`[data-edit-id="${issue.id}"]`)?.focus();
      }); row.append(form);
    } else {
      const label = document.createElement('label'); label.className = 'issue-title';
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = issue.done; checkbox.setAttribute('aria-label', `Complete ${issue.title}`);
      checkbox.addEventListener('change', () => { issue.done = checkbox.checked; save(); render(); });
      const title = document.createElement('span'); title.textContent = issue.title; label.append(checkbox, title);
      const edit = button('Edit', `Edit ${issue.title}`, () => { editing = issue.id; render(); document.getElementById(`edit-${issue.id}`)?.focus(); }); edit.dataset.editId = issue.id;
      const remove = button('Delete', `Delete ${issue.title}`, () => { issues = issues.filter(value => value.id !== issue.id); save(); render(); });
      const actions = document.createElement('div'); actions.className = 'issue-actions'; actions.append(edit, remove); row.append(label, actions);
    }
    elements['issue-list'].append(row);
  }
}
elements['new-issue'].addEventListener('submit', event => {
  event.preventDefault(); const title = elements['issue-title'].value.trim();
  if (!title) { elements['issue-title'].focus(); return; }
  if (issues.length >= 500) { elements.notice.textContent = 'This tracker holds up to 500 issues. Remove older issues to add more.'; return; }
  issues.push({ id: crypto.randomUUID(), title, done: false }); elements['issue-title'].value = ''; editing = undefined; save(); render(); elements['issue-title'].focus();
});
elements.search.addEventListener('input', render); elements.status.addEventListener('change', render);
render();
