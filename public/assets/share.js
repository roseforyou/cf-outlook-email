const token = location.pathname.split('/').filter(Boolean).at(-1);
const emailContainer = document.getElementById('emails');
const refreshButton = document.getElementById('refresh');
const latestCode = document.getElementById('latest-code');
let refreshing = false;
let toastTimer;

function showToast(message) {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 1800);
}

async function copyCode(code) {
  try {
    await navigator.clipboard.writeText(code);
    showToast('验证码已复制');
  } catch {
    showToast('复制失败，请检查浏览器权限');
  }
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function renderEmails(data) {
  document.getElementById('mailbox').textContent = data.email;
  document.getElementById('mail-count').textContent = `${data.items.length} 封`;
  const newestCode = data.items.find((mail) => mail.verificationCode)?.verificationCode;
  latestCode.textContent = newestCode || '暂无验证码';
  latestCode.classList.toggle('empty', !newestCode);
  latestCode.disabled = !newestCode;
  latestCode.onclick = newestCode ? () => copyCode(newestCode) : null;

  if (!data.items.length) {
    emailContainer.innerHTML = '<p class="message">收件箱暂无邮件</p>';
    return;
  }
  emailContainer.replaceChildren(...data.items.map((mail) => {
    const article = document.createElement('article');
    article.className = 'email';
    const head = document.createElement('div');
    head.className = 'email-head';
    const subject = document.createElement('h3');
    subject.className = 'subject';
    subject.textContent = mail.subject || '(无主题)';
    const date = document.createElement('time');
    date.className = 'date';
    date.textContent = formatDate(mail.receivedDateTime);
    head.append(subject, date);
    const sender = document.createElement('p');
    sender.className = 'sender';
    sender.textContent = [mail.from?.name, mail.from?.address].filter(Boolean).join(' · ') || '未知发件人';
    const preview = document.createElement('p');
    preview.className = 'preview';
    preview.textContent = mail.bodyPreview || '（无正文预览）';
    article.append(head, sender, preview);
    if (mail.verificationCode) {
      const code = document.createElement('button');
      code.className = 'email-code';
      code.type = 'button';
      code.textContent = `验证码：${mail.verificationCode} · 点击复制`;
      code.addEventListener('click', () => copyCode(mail.verificationCode));
      article.append(code);
    }
    return article;
  }));
}

async function refreshEmails() {
  if (refreshing) return;
  refreshing = true;
  refreshButton.disabled = true;
  refreshButton.textContent = '正在刷新...';
  try {
    const response = await fetch(`/s/${encodeURIComponent(token)}/data`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    const result = await response.json();
    if (!response.ok || !result.success) {
      throw new Error(result.error?.message || '收码链接无效或已禁用');
    }
    renderEmails(result.data);
    document.getElementById('updated').textContent = `更新于 ${new Date().toLocaleTimeString()}`;
  } catch (error) {
    emailContainer.replaceChildren();
    const message = document.createElement('p');
    message.className = 'message';
    message.textContent = error.message || '暂时无法读取邮件，请稍后重试';
    emailContainer.append(message);
    document.getElementById('mailbox').textContent = '邮箱不可用';
    latestCode.textContent = '暂无验证码';
    latestCode.disabled = true;
  } finally {
    refreshing = false;
    refreshButton.disabled = false;
    refreshButton.textContent = '刷新邮件';
  }
}

refreshButton.addEventListener('click', refreshEmails);
refreshEmails();
setInterval(refreshEmails, 10000);
