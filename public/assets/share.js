const token = location.pathname.split('/').filter(Boolean).at(-1);
const emailContainer = document.getElementById('emails');
const refreshButton = document.getElementById('refresh');
const latestCode = document.getElementById('latest-code');
const mailboxAddress = document.getElementById('mailbox');
const copyEmailButton = document.getElementById('copy-email');
const mailDetails = new Map();
let openMailId = null;
let refreshing = false;
let toastTimer;

function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 1800);
}

async function copyText(value, successMessage) {
  try {
    await navigator.clipboard.writeText(value);
    showToast(successMessage);
  } catch {
    showToast('复制失败，请检查浏览器权限');
  }
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function bodyAsText(detail) {
  if (detail.bodyContentType !== 'html') return detail.body || '（无正文）';
  const parsed = new DOMParser().parseFromString(detail.body || '', 'text/html');
  parsed.querySelectorAll('script,style,iframe,object,embed,svg').forEach((node) => node.remove());
  parsed.querySelectorAll('br').forEach((node) => node.replaceWith('\n'));
  parsed.querySelectorAll('p,div,li,tr,h1,h2,h3').forEach((node) => node.append('\n'));
  return (parsed.body.innerText || parsed.body.textContent || '').trim() || '（无正文）';
}

function renderDetailPanel(panel, detail) {
  panel.replaceChildren();
  const meta = document.createElement('p');
  meta.className = 'detail-meta';
  meta.textContent = `发件人：${[detail.from?.name, detail.from?.address].filter(Boolean).join(' · ') || '未知'} · ${formatDate(detail.receivedDateTime)}`;
  const body = document.createElement('pre');
  body.className = 'detail-body';
  body.textContent = bodyAsText(detail);
  panel.append(meta, body);
}

async function toggleMailDetail(messageId, panel, button) {
  if (openMailId === messageId) {
    panel.hidden = true;
    button.textContent = '查看邮件';
    openMailId = null;
    return;
  }
  if (openMailId) {
    const previousPanel = document.querySelector(`[data-mail-detail="${CSS.escape(openMailId)}"]`);
    const previousButton = document.querySelector(`[data-mail-toggle="${CSS.escape(openMailId)}"]`);
    if (previousPanel) previousPanel.hidden = true;
    if (previousButton) previousButton.textContent = '查看邮件';
  }
  openMailId = messageId;
  panel.hidden = false;
  button.textContent = '收起邮件';
  panel.replaceChildren();
  const loading = document.createElement('p');
  loading.className = 'message';
  loading.textContent = '正在读取邮件...';
  panel.append(loading);

  if (!mailDetails.has(messageId)) {
    try {
      const url = new URL(`/s/${encodeURIComponent(token)}/email`, location.origin);
      url.searchParams.set('id', messageId);
      const response = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.success) throw new Error(result?.error?.message || '无法读取这封邮件');
      mailDetails.set(messageId, result.data);
      const currentPanel = document.querySelector(`[data-mail-detail="${CSS.escape(messageId)}"]`);
      if (openMailId === messageId && currentPanel) renderDetailPanel(currentPanel, result.data);
    } catch (error) {
      const currentPanel = document.querySelector(`[data-mail-detail="${CSS.escape(messageId)}"]`);
      if (openMailId !== messageId || !currentPanel) return;
      currentPanel.replaceChildren();
      const message = document.createElement('p');
      message.className = 'message';
      message.textContent = error.message || '无法读取这封邮件';
      currentPanel.append(message);
      return;
    }
  }
  const currentPanel = document.querySelector(`[data-mail-detail="${CSS.escape(messageId)}"]`);
  if (openMailId === messageId && currentPanel) renderDetailPanel(currentPanel, mailDetails.get(messageId));
}

function renderEmails(data) {
  mailboxAddress.textContent = data.email;
  copyEmailButton.disabled = !data.email;
  copyEmailButton.onclick = data.email
    ? () => copyText(data.email, '邮箱地址已复制')
    : null;
  document.getElementById('mail-count').textContent = `${data.items.length} 封`;
  const newestCode = data.items.find((mail) => mail.verificationCode)?.verificationCode;
  latestCode.textContent = newestCode || '暂无验证码';
  latestCode.classList.toggle('empty', !newestCode);
  latestCode.disabled = !newestCode;
  latestCode.onclick = newestCode ? () => copyText(newestCode, '验证码已复制') : null;

  if (!data.items.length) {
    emailContainer.replaceChildren();
    const empty = document.createElement('p');
    empty.className = 'message';
    empty.textContent = '收件箱暂无邮件';
    emailContainer.append(empty);
    return;
  }

  emailContainer.replaceChildren(...data.items.map((mail) => {
    const article = document.createElement('article');
    article.className = 'email';
    const row = document.createElement('div');
    row.className = 'email-row';
    const main = document.createElement('div');
    main.className = 'email-main';
    const subject = document.createElement('h3');
    subject.className = 'subject';
    subject.textContent = mail.subject || '(无主题)';
    const sender = document.createElement('p');
    sender.className = 'sender';
    sender.textContent = [mail.from?.name, mail.from?.address].filter(Boolean).join(' · ') || '未知发件人';
    const preview = document.createElement('p');
    preview.className = 'preview';
    preview.textContent = mail.bodyPreview || '（无正文预览）';
    const actions = document.createElement('div');
    actions.className = 'email-actions';
    if (mail.verificationCode) {
      const code = document.createElement('button');
      code.className = 'email-code';
      code.type = 'button';
      code.textContent = `验证码 ${mail.verificationCode} · 复制`;
      code.addEventListener('click', () => copyText(mail.verificationCode, '验证码已复制'));
      actions.append(code);
    }
    const detailToggle = document.createElement('button');
    detailToggle.className = 'detail-toggle';
    detailToggle.type = 'button';
    detailToggle.dataset.mailToggle = mail.id;
    detailToggle.textContent = openMailId === mail.id ? '收起邮件' : '查看邮件';
    const detailPanel = document.createElement('section');
    detailPanel.className = 'email-detail';
    detailPanel.dataset.mailDetail = mail.id;
    detailPanel.hidden = openMailId !== mail.id;
    detailToggle.addEventListener('click', () => toggleMailDetail(mail.id, detailPanel, detailToggle));
    actions.append(detailToggle);
    main.append(subject, sender, preview, actions);
    const date = document.createElement('time');
    date.className = 'date';
    date.textContent = formatDate(mail.receivedDateTime);
    row.append(main, date);
    article.append(row);
    if (!detailPanel.hidden && mailDetails.has(mail.id)) renderDetailPanel(detailPanel, mailDetails.get(mail.id));
    else if (!detailPanel.hidden) {
      const loading = document.createElement('p');
      loading.className = 'message';
      loading.textContent = '正在读取邮件...';
      detailPanel.append(loading);
    }
    article.append(detailPanel);
    return article;
  }));
}

async function refreshEmails() {
  if (refreshing) return;
  refreshing = true;
  refreshButton.disabled = true;
  refreshButton.lastElementChild.textContent = '刷新中';
  try {
    const response = await fetch(`/s/${encodeURIComponent(token)}/data`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result?.success) throw new Error(result?.error?.message || '收码链接无效或已禁用');
    renderEmails(result.data);
    document.getElementById('updated').textContent = `更新于 ${new Date().toLocaleTimeString()}`;
  } catch (error) {
    emailContainer.replaceChildren();
    const message = document.createElement('p');
    message.className = 'message';
    message.textContent = error.message || '暂时无法读取邮件，请稍后重试';
    emailContainer.append(message);
    mailboxAddress.textContent = '邮箱不可用';
    copyEmailButton.disabled = true;
    latestCode.textContent = '暂无验证码';
    latestCode.disabled = true;
  } finally {
    refreshing = false;
    refreshButton.disabled = false;
    refreshButton.lastElementChild.textContent = '刷新';
  }
}

refreshButton.addEventListener('click', refreshEmails);
refreshEmails();
setInterval(refreshEmails, 10000);
